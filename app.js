/**
 * LeafLogic – Smart Plant Care & Monitoring System
 * Pure Vanilla JavaScript (ES5/ES6 compatible, works offline via file://)
 *
 * Architecture:
 *  1. DateUtils                  – Midnight-normalized local date math
 *  2. StateStorage               – localStorage persistence with try/catch error handling
 *  3. PhotoStorageService        – IndexedDB binary photo storage (separated from analysis)
 *  4. WateringEngine             – Seasonal intervals, status, postponements & health score
 *  5. SymptomRuleEngine          – Offline rule-based symptom + watering-history analysis
 *  6. ImageAnalysisIntegration   – Clearly separated future AI image diagnosis extension point
 *  7. UI Controllers & Renderers – SPA section routing, forms, filters, modals & journal
 */

(function () {
  'use strict';

  const DATA = window.LeafLogicData;
  const STORAGE_KEY = 'leaflogic_app_state_v1';
  const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB
  const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const ALLOWED_IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];

  /* ==========================================================================
     1. DATE UTILITIES (Local midnight-normalized, DST-safe)
     ========================================================================== */

  const DateUtils = {
    parseLocalDate: function (dateStr) {
      if (!dateStr || typeof dateStr !== 'string') return null;
      const parts = dateStr.split('-');
      if (parts.length !== 3) return null;
      const y = Number(parts[0]);
      const m = Number(parts[1]);
      const d = Number(parts[2]);
      if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
      const dt = new Date(y, m - 1, d, 0, 0, 0, 0);
      if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
        return null;
      }
      return dt;
    },

    toDateKey: function (dateObj) {
      const y = dateObj.getFullYear();
      const m = String(dateObj.getMonth() + 1).padStart(2, '0');
      const d = String(dateObj.getDate()).padStart(2, '0');
      return y + '-' + m + '-' + d;
    },

    todayKey: function () {
      const now = new Date();
      const localMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
      return DateUtils.toDateKey(localMidnight);
    },

    addDays: function (dateStr, days) {
      const dt = DateUtils.parseLocalDate(dateStr);
      if (!dt) return DateUtils.todayKey();
      const next = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + Number(days), 0, 0, 0, 0);
      return DateUtils.toDateKey(next);
    },

    diffDays: function (fromDateStr, toDateStr) {
      const a = DateUtils.parseLocalDate(fromDateStr);
      const b = DateUtils.parseLocalDate(toDateStr);
      if (!a || !b) return 0;
      const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
      const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
      return Math.round((utcB - utcA) / 86400000);
    },

    formatDisplay: function (dateStr) {
      const dt = DateUtils.parseLocalDate(dateStr);
      if (!dt) return 'Unknown date';
      return dt.toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric'
      });
    },

    formatRelativeDue: function (daysRemaining) {
      if (daysRemaining < -1) return Math.abs(daysRemaining) + ' days overdue';
      if (daysRemaining === -1) return '1 day overdue';
      if (daysRemaining === 0) return 'Due today';
      if (daysRemaining === 1) return 'In 1 day';
      return 'In ' + daysRemaining + ' days';
    }
  };

  /* ==========================================================================
     2. LOCALSTORAGE PERSISTENCE LAYER
     ========================================================================== */

  const StateStorage = {
    lastError: null,

    load: function () {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw === null) {
          return null;
        }
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.plants)) {
          return null;
        }
        return {
          version: 1,
          season: DATA.SEASON_CONFIG[parsed.season] ? parsed.season : 'standard',
          plants: parsed.plants,
          photos: Array.isArray(parsed.photos) ? parsed.photos : []
        };
      } catch (err) {
        StateStorage.lastError = 'Could not read saved plant data from browser storage (' + err.message + ').';
        return null;
      }
    },

    save: function (stateObj) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stateObj));
        return true;
      } catch (err) {
        showStorageWarning('Unable to save changes to localStorage: ' + err.message);
        return false;
      }
    }
  };

  /* ==========================================================================
     3. INDEXEDDB PHOTO STORAGE LAYER (Separated from Symptom Analysis)
     ========================================================================== */

  const PhotoStorageService = {
    DB_NAME: 'LeafLogicPhotoDB',
    STORE_NAME: 'photos',
    DB_VERSION: 1,
    db: null,
    supported: true,
    urlCache: new Map(),

    init: function () {
      return new Promise(function (resolve) {
        if (!('indexedDB' in window)) {
          PhotoStorageService.supported = false;
          showStorageWarning('IndexedDB is not supported in this browser. Photographs cannot be saved persistently.');
          resolve(false);
          return;
        }

        try {
          const request = window.indexedDB.open(PhotoStorageService.DB_NAME, PhotoStorageService.DB_VERSION);

          request.onupgradeneeded = function (event) {
            const db = event.target.result;
            if (!db.objectStoreNames.contains(PhotoStorageService.STORE_NAME)) {
              db.createObjectStore(PhotoStorageService.STORE_NAME, { keyPath: 'id' });
            }
          };

          request.onsuccess = function (event) {
            PhotoStorageService.db = event.target.result;
            PhotoStorageService.supported = true;
            resolve(true);
          };

          request.onerror = function () {
            PhotoStorageService.supported = false;
            showStorageWarning('Could not open IndexedDB photo storage. Plant data still works, but photo storage may be limited.');
            resolve(false);
          };
        } catch (err) {
          PhotoStorageService.supported = false;
          showStorageWarning('IndexedDB unavailable: ' + err.message);
          resolve(false);
        }
      });
    },

    validateFile: function (file) {
      if (!file) {
        return { valid: false, error: 'Please choose an image file.' };
      }
      const lowerName = (file.name || '').toLowerCase();
      const hasAllowedExt = ALLOWED_IMAGE_EXTS.some(function (ext) {
        return lowerName.endsWith(ext);
      });
      const hasAllowedMime = ALLOWED_IMAGE_TYPES.indexOf(file.type) !== -1;

      if (!hasAllowedMime && !hasAllowedExt) {
        return {
          valid: false,
          error: 'Unsupported file type. Please choose a JPG, JPEG, PNG, or WEBP image.'
        };
      }
      if (file.size <= 0) {
        return { valid: false, error: 'Selected image file appears to be empty.' };
      }
      if (file.size > MAX_PHOTO_BYTES) {
        return {
          valid: false,
          error: 'Image exceeds the 5 MB size limit. Please choose a smaller photograph.'
        };
      }
      return { valid: true, error: '' };
    },

    saveBlob: function (photoId, blob) {
      return new Promise(function (resolve) {
        if (!PhotoStorageService.supported || !PhotoStorageService.db) {
          resolve({ ok: false, error: 'IndexedDB photo storage is unavailable in this browser session.' });
          return;
        }

        try {
          const tx = PhotoStorageService.db.transaction([PhotoStorageService.STORE_NAME], 'readwrite');
          const store = tx.objectStore(PhotoStorageService.STORE_NAME);
          const req = store.put({
            id: photoId,
            blob: blob,
            savedAt: Date.now()
          });

          req.onsuccess = function () {
            const url = URL.createObjectURL(blob);
            PhotoStorageService.urlCache.set(photoId, url);
            resolve({ ok: true, url: url });
          };

          req.onerror = function () {
            resolve({ ok: false, error: 'Failed to store photograph in IndexedDB (storage quota or permission error).' });
          };
        } catch (err) {
          resolve({ ok: false, error: 'IndexedDB write error: ' + err.message });
        }
      });
    },

    getPhotoUrl: function (photoId) {
      if (!photoId) return Promise.resolve('');
      if (PhotoStorageService.urlCache.has(photoId)) {
        return Promise.resolve(PhotoStorageService.urlCache.get(photoId));
      }
      if (!PhotoStorageService.supported || !PhotoStorageService.db) {
        return Promise.resolve('');
      }

      return new Promise(function (resolve) {
        try {
          const tx = PhotoStorageService.db.transaction([PhotoStorageService.STORE_NAME], 'readonly');
          const store = tx.objectStore(PhotoStorageService.STORE_NAME);
          const req = store.get(photoId);

          req.onsuccess = function (event) {
            const record = event.target.result;
            if (record && record.blob) {
              const url = URL.createObjectURL(record.blob);
              PhotoStorageService.urlCache.set(photoId, url);
              resolve(url);
            } else {
              resolve('');
            }
          };

          req.onerror = function () {
            resolve('');
          };
        } catch (err) {
          resolve('');
        }
      });
    },

    deleteBlob: function (photoId) {
      if (PhotoStorageService.urlCache.has(photoId)) {
        URL.revokeObjectURL(PhotoStorageService.urlCache.get(photoId));
        PhotoStorageService.urlCache.delete(photoId);
      }

      return new Promise(function (resolve) {
        if (!PhotoStorageService.supported || !PhotoStorageService.db) {
          resolve(false);
          return;
        }
        try {
          const tx = PhotoStorageService.db.transaction([PhotoStorageService.STORE_NAME], 'readwrite');
          const store = tx.objectStore(PhotoStorageService.STORE_NAME);
          const req = store.delete(photoId);
          req.onsuccess = function () { resolve(true); };
          req.onerror = function () { resolve(false); };
        } catch (err) {
          resolve(false);
        }
      });
    },

    clearAll: function () {
      PhotoStorageService.urlCache.forEach(function (url) {
        URL.revokeObjectURL(url);
      });
      PhotoStorageService.urlCache.clear();

      return new Promise(function (resolve) {
        if (!PhotoStorageService.supported || !PhotoStorageService.db) {
          resolve(false);
          return;
        }
        try {
          const tx = PhotoStorageService.db.transaction([PhotoStorageService.STORE_NAME], 'readwrite');
          const store = tx.objectStore(PhotoStorageService.STORE_NAME);
          const req = store.clear();
          req.onsuccess = function () { resolve(true); };
          req.onerror = function () { resolve(false); };
        } catch (err) {
          resolve(false);
        }
      });
    }
  };

  /* ==========================================================================
     4. SMART WATERING & HEALTH SCORE ENGINE
     ========================================================================== */

  const WateringEngine = {
    getAdjustedInterval: function (baseDays, seasonId) {
      const season = DATA.SEASON_CONFIG[seasonId] || DATA.SEASON_CONFIG.standard;
      const base = Math.max(1, Number(baseDays) || 1);
      return Math.max(1, Math.round(base * season.multiplier));
    },

    getSnapshot: function (plant, seasonId) {
      const today = DateUtils.todayKey();
      const baseDays = Math.max(1, Number(plant.wateringFrequencyDays) || 1);
      const adjustedDays = WateringEngine.getAdjustedInterval(baseDays, seasonId);
      const calculatedNextDate = DateUtils.addDays(plant.lastWateredDate, adjustedDays);

      let effectiveNextDate = calculatedNextDate;
      let isPostponed = false;

      if (
        plant.postponedUntilDate &&
        DateUtils.diffDays(plant.lastWateredDate, plant.postponedUntilDate) > 0 &&
        DateUtils.diffDays(calculatedNextDate, plant.postponedUntilDate) > 0
      ) {
        effectiveNextDate = plant.postponedUntilDate;
        isPostponed = true;
      }

      const daysRemaining = DateUtils.diffDays(today, effectiveNextDate);
      let status = 'UPCOMING';
      let badgeClass = 'badge-upcoming';

      if (daysRemaining < 0) {
        status = 'OVERDUE';
        badgeClass = 'badge-overdue';
      } else if (daysRemaining === 0) {
        status = 'WATER TODAY';
        badgeClass = 'badge-today';
      }

      return {
        baseDays: baseDays,
        adjustedDays: adjustedDays,
        calculatedNextDate: calculatedNextDate,
        nextWateringDate: effectiveNextDate,
        isPostponed: isPostponed,
        postponeReason: isPostponed ? (plant.postponeReason || 'Postponed after check') : '',
        daysRemaining: daysRemaining,
        status: status,
        badgeClass: badgeClass,
        relativeLabel: DateUtils.formatRelativeDue(daysRemaining)
      };
    },

    countRecentWaterings: function (plant, lookbackDays) {
      const today = DateUtils.todayKey();
      const history = Array.isArray(plant.history) ? plant.history : [];
      return history.filter(function (entry) {
        if (entry.type !== 'watered') return false;
        const delta = DateUtils.diffDays(entry.date, today);
        return delta >= 0 && delta <= lookbackDays;
      }).length;
    },

    computeHealthIndicator: function (plant, seasonId) {
      const snap = WateringEngine.getSnapshot(plant, seasonId);
      const recentWaterings7d = WateringEngine.countRecentWaterings(plant, 7);
      const today = DateUtils.todayKey();
      const history = Array.isArray(plant.history) ? plant.history : [];

      let score = 95;

      // Schedule adherence penalty
      if (snap.daysRemaining < 0) {
        score -= Math.min(55, Math.abs(snap.daysRemaining) * 12);
      } else if (snap.daysRemaining === 0) {
        score -= 10;
      }

      // Frequent watering penalty (possible overwatering risk)
      if (recentWaterings7d >= 3 && snap.adjustedDays > 2) {
        score -= 22;
      } else if (recentWaterings7d >= 4) {
        score -= 25;
      }

      // Recent reported symptoms penalty (last 14 days)
      const recentChecks = history.filter(function (entry) {
        if (entry.type !== 'health_check') return false;
        const delta = DateUtils.diffDays(entry.date, today);
        return delta >= 0 && delta <= 14;
      });
      if (recentChecks.length > 0) {
        const latestCheck = recentChecks[recentChecks.length - 1];
        const symptomCount = Array.isArray(latestCheck.symptoms) ? latestCheck.symptoms.length : 0;
        if (symptomCount >= 3) {
          score -= 18;
        } else if (symptomCount >= 1) {
          score -= 10;
        }
      }

      score = Math.max(0, Math.min(100, Math.round(score)));

      let label = 'Happy plant';
      let barClass = 'health-fill-happy';
      let badgeClass = 'badge-upcoming';

      if (score < 55 || snap.daysRemaining <= -3 || (recentWaterings7d >= 3 && snap.adjustedDays > 2)) {
        label = 'Needs attention';
        barClass = 'health-fill-attention';
        badgeClass = 'badge-overdue';
      } else if (snap.daysRemaining <= 0 || score < 80) {
        label = 'Thirsty plant';
        barClass = 'health-fill-thirsty';
        badgeClass = 'badge-today';
      }

      return {
        score: score,
        label: label,
        barClass: barClass,
        badgeClass: badgeClass,
        recentWaterings7d: recentWaterings7d
      };
    }
  };

  /* ==========================================================================
     5. OFFLINE RULE-BASED SYMPTOM ANALYSIS ENGINE
     ========================================================================== */

  const SymptomRuleEngine = {
    analyze: function (plant, selectedSymptomIds, seasonId) {
      const snap = WateringEngine.getSnapshot(plant, seasonId);
      const waterings7d = WateringEngine.countRecentWaterings(plant, 7);
      const causeMap = {};

      selectedSymptomIds.forEach(function (symId) {
        const symDef = DATA.SYMPTOM_CATALOG.find(function (item) {
          return item.id === symId;
        });
        if (!symDef) return;

        symDef.causes.forEach(function (cause) {
          if (!causeMap[cause.id]) {
            causeMap[cause.id] = {
              id: cause.id,
              title: cause.title,
              action: cause.action,
              score: 0,
              matchedSymptoms: [],
              historyReason: ''
            };
          }
          // Multiple matching symptoms accumulate weight
          causeMap[cause.id].score += cause.baseWeight;
          causeMap[cause.id].matchedSymptoms.push(symDef.label);
        });
      });

      // Combine symptom rules with plant watering history
      const hasYellowLower = selectedSymptomIds.indexOf('yellow-lower-leaves') !== -1;
      const hasDrooping = selectedSymptomIds.indexOf('drooping-leaves') !== -1;
      const hasCrispyTips = selectedSymptomIds.indexOf('brown-crispy-tips') !== -1;

      if (hasYellowLower && waterings7d >= 3 && causeMap['overwatering']) {
        causeMap['overwatering'].score += 36;
        causeMap['overwatering'].historyReason =
          'Increased likelihood: ' + waterings7d + ' watering records found within the last 7 days.';
      }

      if (hasDrooping) {
        if (snap.daysRemaining < 0 && causeMap['underwatering']) {
          causeMap['underwatering'].score += 32;
          causeMap['underwatering'].historyReason =
            'Increased likelihood: plant is currently ' + Math.abs(snap.daysRemaining) + ' day(s) overdue for watering.';
        }
        if (waterings7d >= 3 && causeMap['overwatering']) {
          causeMap['overwatering'].score += 30;
          causeMap['overwatering'].historyReason =
            'Increased likelihood: ' + waterings7d + ' watering records logged in the last 7 days.';
        }
      }

      if (hasCrispyTips && snap.daysRemaining <= -2 && causeMap['inconsistent-watering']) {
        causeMap['inconsistent-watering'].score += 22;
        causeMap['inconsistent-watering'].historyReason =
          'Schedule note: plant is currently overdue, which can contribute to uneven root moisture.';
      }

      const ranked = Object.keys(causeMap)
        .map(function (key) { return causeMap[key]; })
        .sort(function (a, b) { return b.score - a.score; })
        .map(function (item) {
          let likelihood = 'Lower';
          let likelihoodBadge = 'badge-neutral';
          if (item.score >= 58) {
            likelihood = 'Higher';
            likelihoodBadge = 'badge-overdue';
          } else if (item.score >= 34) {
            likelihood = 'Moderate';
            likelihoodBadge = 'badge-today';
          }
          return {
            id: item.id,
            title: item.title,
            action: item.action,
            score: item.score,
            likelihood: likelihood,
            likelihoodBadge: likelihoodBadge,
            matchedSymptoms: item.matchedSymptoms,
            historyReason: item.historyReason
          };
        });

      const contextParts = [
        'Watering status: ' + snap.status + ' (' + snap.relativeLabel + ')',
        'Watered ' + waterings7d + ' time(s) in the last 7 days',
        'Base interval: every ' + plant.wateringFrequencyDays + ' day(s)'
      ];

      return {
        causes: ranked,
        wateringContextSummary: contextParts.join(' • '),
        physicalInspectionReminder:
          'Physically inspect the top 1–2 inches of soil moisture, pot drainage holes, stems, and leaf undersides before taking action.',
        disclaimer:
          'These are possible causes, not a confirmed diagnosis. Check soil moisture and roots to confirm.'
      };
    }
  };

  /* ==========================================================================
     6. FUTURE AI IMAGE ANALYSIS INTEGRATION LAYER
     ========================================================================== */

  /**
   * Architectural boundary reserved for genuine AI image diagnosis in a future version.
   * Currently strictly offline: does not call external APIs, require API keys,
   * inspect image pixels, or fabricate AI diagnoses.
   */
  const ImageAnalysisIntegration = {
    isAvailable: function () {
      return false;
    },

    getStatusMessage: function () {
      return 'Automatic AI image diagnosis is planned for a future version. Current analysis uses manually selected symptoms and rule-based suggestions.';
    },

    /**
     * Future entry point for an on-device or user-configured vision analyzer.
     * @param {Object} _photoRecord - Metadata/blob reference stored via PhotoStorageService
     * @param {Object} _plantContext - Plant profile and watering context
     */
    analyzeImageAsync: function (_photoRecord, _plantContext) {
      return Promise.resolve({
        available: false,
        mode: 'offline-rule-engine',
        message: ImageAnalysisIntegration.getStatusMessage(),
        findings: []
      });
    }
  };

  /* ==========================================================================
     APPLICATION STATE & DEMO DATA
     ========================================================================== */

  let appState = {
    version: 1,
    season: 'standard',
    plants: [],
    photos: []
  };

  let activeSection = 'dashboard';
  let activeConfirmHandler = null;
  let activeSoilPlantId = null;
  const expandedHistoryIds = new Set();

  // Pending file selections for forms (separated cleanly from analysis)
  const pendingUploads = {
    addPlant: null,      // { file, previewUrl }
    editPlant: null,     // { file, previewUrl }
    healthCheck: null,   // { mode: 'new'|'existing', file?, photoId?, previewUrl? }
    journal: null        // { file, previewUrl }
  };

  function generateId(prefix) {
    return prefix + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  }

  function createDemoData() {
    const today = DateUtils.todayKey();

    const peaceLily = {
      id: 'demo_peace_lily',
      name: 'Peace Lily',
      location: 'Living Room',
      category: 'Flowering',
      sunlight: 'Low',
      wateringFrequencyDays: 4,
      lastWateredDate: DateUtils.addDays(today, -7), // 3 days overdue
      postponedUntilDate: null,
      postponeReason: '',
      notes: 'Keep out of harsh afternoon sun. Prefers filtered water when possible.',
      createdAt: DateUtils.addDays(today, -24),
      history: [
        {
          id: 'h_pl_1',
          date: DateUtils.addDays(today, -24),
          type: 'added',
          title: 'Plant added',
          detail: 'Registered Peace Lily in Living Room (every 4 days).'
        },
        {
          id: 'h_pl_2',
          date: DateUtils.addDays(today, -11),
          type: 'watered',
          title: 'Watered',
          detail: 'Watered deeply after top inch felt dry.'
        },
        {
          id: 'h_pl_3',
          date: DateUtils.addDays(today, -7),
          type: 'watered',
          title: 'Watered',
          detail: 'Routine watering completed.'
        }
      ]
    };

    const tulsi = {
      id: 'demo_tulsi',
      name: 'Balcony Tulsi',
      location: 'Balcony',
      category: 'Herb',
      sunlight: 'Bright',
      wateringFrequencyDays: 2,
      lastWateredDate: DateUtils.addDays(today, -2), // Due today
      postponedUntilDate: null,
      postponeReason: '',
      notes: 'Receives 4–5 hours of morning sunlight on the east balcony.',
      createdAt: DateUtils.addDays(today, -18),
      history: [
        {
          id: 'h_tu_1',
          date: DateUtils.addDays(today, -18),
          type: 'added',
          title: 'Plant added',
          detail: 'Registered Balcony Tulsi in Balcony (every 2 days).'
        },
        {
          id: 'h_tu_2',
          date: DateUtils.addDays(today, -4),
          type: 'watered',
          title: 'Watered',
          detail: 'Morning watering.'
        },
        {
          id: 'h_tu_3',
          date: DateUtils.addDays(today, -2),
          type: 'watered',
          title: 'Watered',
          detail: 'Watered thoroughly until excess drained.'
        }
      ]
    };

    const monstera = {
      id: 'demo_monstera',
      name: 'Monstera Deliciosa',
      location: 'Living Room',
      category: 'Foliage',
      sunlight: 'Medium',
      wateringFrequencyDays: 7,
      lastWateredDate: DateUtils.addDays(today, -4), // Upcoming in 3 days
      postponedUntilDate: null,
      postponeReason: '',
      notes: 'Chunky bark & coco-coir potting mix. Wipe leaves biweekly.',
      createdAt: DateUtils.addDays(today, -30),
      history: [
        {
          id: 'h_mo_1',
          date: DateUtils.addDays(today, -30),
          type: 'added',
          title: 'Plant added',
          detail: 'Registered Monstera Deliciosa in Living Room (every 7 days).'
        },
        {
          id: 'h_mo_2',
          date: DateUtils.addDays(today, -11),
          type: 'watered',
          title: 'Watered',
          detail: 'Regular weekly soak.'
        },
        {
          id: 'h_mo_3',
          date: DateUtils.addDays(today, -4),
          type: 'watered',
          title: 'Watered',
          detail: 'Soil top inch was dry; watered evenly.'
        }
      ]
    };

    const snakePlant = {
      id: 'demo_snake_plant',
      name: 'Snake Plant',
      location: 'Bedroom',
      category: 'Succulent',
      sunlight: 'Low',
      wateringFrequencyDays: 14,
      lastWateredDate: DateUtils.addDays(today, -5), // Upcoming in 9 days
      postponedUntilDate: null,
      postponeReason: '',
      notes: 'Drought-tolerant; avoid letting water sit in the center rosette.',
      createdAt: DateUtils.addDays(today, -40),
      history: [
        {
          id: 'h_sn_1',
          date: DateUtils.addDays(today, -40),
          type: 'added',
          title: 'Plant added',
          detail: 'Registered Snake Plant in Bedroom (every 14 days).'
        },
        {
          id: 'h_sn_2',
          date: DateUtils.addDays(today, -19),
          type: 'watered',
          title: 'Watered',
          detail: 'Light soak after soil dried completely.'
        },
        {
          id: 'h_sn_3',
          date: DateUtils.addDays(today, -5),
          type: 'watered',
          title: 'Watered',
          detail: 'Watered cleanly around pot rim.'
        }
      ]
    };

    return {
      version: 1,
      season: 'standard',
      plants: [peaceLily, tulsi, monstera, snakePlant],
      photos: []
    };
  }

  function persistState() {
    StateStorage.save(appState);
  }

  function findPlant(plantId) {
    return appState.plants.find(function (p) { return p.id === plantId; }) || null;
  }

  function getPlantPhotos(plantId) {
    return appState.photos
      .filter(function (ph) { return ph.plantId === plantId; })
      .sort(function (a, b) {
        return a.createdAtMs - b.createdAtMs;
      });
  }

  function getLatestPlantPhoto(plantId) {
    const list = getPlantPhotos(plantId);
    return list.length > 0 ? list[list.length - 1] : null;
  }

  function addPlantHistoryEntry(plant, entry) {
    if (!Array.isArray(plant.history)) {
      plant.history = [];
    }
    plant.history.push(Object.assign({
      id: generateId('hist'),
      date: DateUtils.todayKey()
    }, entry));
  }

  /* ==========================================================================
     SAFE HTML & DEFAULT SVG ILLUSTRATIONS
     ========================================================================== */

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getDefaultPlantSvg(category) {
    const label = category || 'Plant';
    return (
      '<svg viewBox="0 0 180 140" width="120" height="94" fill="none" aria-label="Default ' + escapeHtml(label) + ' illustration">' +
      '<ellipse cx="90" cy="120" rx="44" ry="8" fill="currentColor" opacity="0.1"/>' +
      '<path d="M62 84h56l-7 34H69l-7-34z" fill="#c97d5d" opacity="0.88"/>' +
      '<rect x="57" y="76" width="66" height="10" rx="4" fill="#b46848"/>' +
      '<path d="M90 76V42" stroke="#1f6e43" stroke-width="4" stroke-linecap="round"/>' +
      '<path d="M90 62c-20 0-30-12-30-28 18 0 30 10 30 28z" fill="#389962"/>' +
      '<path d="M90 54c20 0 30-12 30-28-18 0-30 10-30 28z" fill="#2d8251"/>' +
      '<path d="M90 42c-10-14-6-26 2-32 10 8 10 20-2 32z" fill="#52b77b"/>' +
      '</svg>'
    );
  }

  function hydratePhotoImages(containerEl) {
    if (!containerEl) return;
    const imgs = containerEl.querySelectorAll('img[data-photo-id]');
    imgs.forEach(function (img) {
      const photoId = img.getAttribute('data-photo-id');
      if (!photoId) return;
      PhotoStorageService.getPhotoUrl(photoId).then(function (url) {
        if (url) {
          img.src = url;
        } else {
          img.alt = 'Stored photograph unavailable';
        }
      });
    });
  }

  /* ==========================================================================
     TOASTS, STORAGE WARNINGS & NAVIGATION
     ========================================================================== */

  function showStorageWarning(message) {
    const banner = document.getElementById('storage-warning-banner');
    if (!banner) return;
    banner.textContent = message;
    banner.hidden = false;
  }

  function showToast(message) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(function () {
      if (toast.parentNode) {
        toast.parentNode.removeChild(toast);
      }
    }, 3400);
  }

  function navigateTo(sectionId) {
    const validSections = [
      'dashboard',
      'my-plants',
      'add-plant',
      'health-check',
      'watering-schedule',
      'photo-journal',
      'plant-history'
    ];
    if (validSections.indexOf(sectionId) === -1) return;

    activeSection = sectionId;

    document.querySelectorAll('.app-section').forEach(function (sec) {
      const match = sec.id === 'section-' + sectionId;
      sec.hidden = !match;
      sec.classList.toggle('is-active', match);
    });

    document.querySelectorAll('.nav-item[data-nav]').forEach(function (btn) {
      const isMatch = btn.getAttribute('data-nav') === sectionId;
      btn.classList.toggle('is-active', isMatch);
      if (isMatch) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    });

    closeMobileSidebar();
    renderAll();

    const mainEl = document.getElementById('main-content');
    if (mainEl) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function openMobileSidebar() {
    const sidebar = document.getElementById('app-sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    const toggle = document.getElementById('mobile-menu-toggle');
    if (!sidebar) return;
    sidebar.classList.add('is-open');
    if (backdrop) backdrop.hidden = false;
    if (toggle) toggle.setAttribute('aria-expanded', 'true');
  }

  function closeMobileSidebar() {
    const sidebar = document.getElementById('app-sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    const toggle = document.getElementById('mobile-menu-toggle');
    if (!sidebar) return;
    sidebar.classList.remove('is-open');
    if (backdrop) backdrop.hidden = true;
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
  }

  /* ==========================================================================
     MODALS & CARE ACTIONS
     ========================================================================== */

  function openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    modal.hidden = false;
    const focusable = modal.querySelector('button, input, select, textarea');
    if (focusable) focusable.focus();
  }

  function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    modal.hidden = true;
  }

  function openConfirmModal(title, message, onConfirm) {
    document.getElementById('confirm-modal-title').textContent = title;
    document.getElementById('confirm-modal-message').textContent = message;
    activeConfirmHandler = onConfirm;
    openModal('modal-confirm');
  }

  function handleMarkAsWatered(plantId) {
    const plant = findPlant(plantId);
    if (!plant) return;
    const today = DateUtils.todayKey();
    plant.lastWateredDate = today;
    plant.postponedUntilDate = null;
    plant.postponeReason = '';

    addPlantHistoryEntry(plant, {
      date: today,
      type: 'watered',
      title: 'Marked as watered',
      detail: 'Watering logged on ' + DateUtils.formatDisplay(today) + '.'
    });

    persistState();
    renderAll();
    showToast(plant.name + ' marked as watered.');
  }

  function handleSkipWatering(plantId) {
    const plant = findPlant(plantId);
    if (!plant) return;
    const today = DateUtils.todayKey();
    const snap = WateringEngine.getSnapshot(plant, appState.season);

    // Postpone check by 1 day from today or current due date (whichever is later)
    const anchorDate = DateUtils.diffDays(today, snap.nextWateringDate) > 0
      ? snap.nextWateringDate
      : today;
    const postponedDate = DateUtils.addDays(anchorDate, 1);

    plant.postponedUntilDate = postponedDate;
    plant.postponeReason = 'Skipped (Rain/Humid)';

    addPlantHistoryEntry(plant, {
      date: today,
      type: 'skipped',
      title: 'Skipped watering (Rain/Humid)',
      detail: 'Postponed next watering check by 1 day to ' + DateUtils.formatDisplay(postponedDate) + '.'
    });

    persistState();
    renderAll();
    showToast('Skipped watering for ' + plant.name + ' (+1 day).');
  }

  function openCheckSoilModal(plantId) {
    const plant = findPlant(plantId);
    if (!plant) return;
    activeSoilPlantId = plantId;

    const snap = WateringEngine.getSnapshot(plant, appState.season);
    const body = document.getElementById('soil-modal-body');

    body.innerHTML =
      '<p><strong>' + escapeHtml(plant.name) + '</strong> (' + escapeHtml(plant.location) + ')</p>' +
      '<p class="panel-subtitle">Current schedule status: <span class="badge ' + snap.badgeClass + '">' + snap.status + '</span> (' + escapeHtml(snap.relativeLabel) + ')</p>' +
      '<div class="soil-tip-banner" style="margin-top:0.85rem">' +
      '<strong>Is the top inch of soil dry?</strong><br>' +
      'Press your finger about 1 inch into the potting mix before deciding to water.' +
      '</div>' +
      '<div id="soil-result-feedback" hidden></div>' +
      '<div class="soil-choice-row">' +
      '<button type="button" id="soil-yes-btn" class="btn btn-primary">Yes, top inch is dry</button>' +
      '<button type="button" id="soil-no-btn" class="btn btn-secondary">No, soil is still moist</button>' +
      '</div>';

    document.getElementById('soil-yes-btn').addEventListener('click', function () {
      processSoilCheck(true);
    });
    document.getElementById('soil-no-btn').addEventListener('click', function () {
      processSoilCheck(false);
    });

    openModal('modal-check-soil');
  }

  function processSoilCheck(isDry) {
    const plant = findPlant(activeSoilPlantId);
    if (!plant) return;

    const today = DateUtils.todayKey();
    const snap = WateringEngine.getSnapshot(plant, appState.season);
    const feedbackEl = document.getElementById('soil-result-feedback');

    if (isDry) {
      addPlantHistoryEntry(plant, {
        date: today,
        type: 'soil_check',
        title: 'Soil moisture check: Dry',
        detail: 'Top inch of soil checked and found dry.'
      });
      persistState();
      renderAll();

      const isDue = snap.daysRemaining <= 0;
      feedbackEl.hidden = false;
      feedbackEl.className = 'alert ' + (isDue ? 'alert-warning' : 'info-disclaimer');
      feedbackEl.innerHTML = isDue
        ? 'The top inch is dry and the plant is due (' + escapeHtml(snap.relativeLabel) + '). Watering now is appropriate.' +
          '<div style="margin-top:0.6rem"><button type="button" id="soil-water-now-btn" class="btn btn-primary btn-sm">Mark as Watered Now</button></div>'
        : 'The top inch feels dry, though the next scheduled check is still ' + escapeHtml(snap.relativeLabel) + '. Water only if deeper soil is also dry and leaves show thirst.';

      const waterNowBtn = document.getElementById('soil-water-now-btn');
      if (waterNowBtn) {
        waterNowBtn.addEventListener('click', function () {
          handleMarkAsWatered(plant.id);
          closeModal('modal-check-soil');
        });
      }
      showToast('Recorded dry soil check for ' + plant.name + '.');
    } else {
      const anchorDate = DateUtils.diffDays(today, snap.nextWateringDate) > 0
        ? snap.nextWateringDate
        : today;
      const postponedDate = DateUtils.addDays(anchorDate, 2);

      plant.postponedUntilDate = postponedDate;
      plant.postponeReason = 'Soil still moist';

      addPlantHistoryEntry(plant, {
        date: today,
        type: 'soil_check',
        title: 'Soil moisture check: Still moist (+2 days)',
        detail: 'Top inch of soil is still moist. Next watering check postponed by 2 days to ' + DateUtils.formatDisplay(postponedDate) + '.'
      });

      persistState();
      renderAll();

      feedbackEl.hidden = false;
      feedbackEl.className = 'info-disclaimer';
      feedbackEl.innerHTML =
        'Good catch! Because the soil is still moist, watering has been postponed by <strong>2 days</strong> (next check: <strong>' +
        escapeHtml(DateUtils.formatDisplay(postponedDate)) + '</strong>).';

      showToast('Postponed ' + plant.name + ' watering check by 2 days.');
    }
  }

  function handleDeletePlant(plantId) {
    const plant = findPlant(plantId);
    if (!plant) return;

    openConfirmModal(
      'Delete Plant',
      'Remove "' + plant.name + '" along with its care history and stored photographs? This cannot be undone.',
      function () {
        const plantPhotos = getPlantPhotos(plantId);
        plantPhotos.forEach(function (ph) {
          PhotoStorageService.deleteBlob(ph.id);
        });
        appState.photos = appState.photos.filter(function (ph) {
          return ph.plantId !== plantId;
        });
        appState.plants = appState.plants.filter(function (p) {
          return p.id !== plantId;
        });
        persistState();
        closeModal('modal-plant-profile');
        renderAll();
        showToast('Deleted ' + plant.name + '.');
      }
    );
  }

  /* ==========================================================================
     PLANT PROFILE MODAL & EDIT PLANT MODAL
     ========================================================================== */

  function openPlantProfile(plantId) {
    const plant = findPlant(plantId);
    if (!plant) return;

    const snap = WateringEngine.getSnapshot(plant, appState.season);
    const health = WateringEngine.computeHealthIndicator(plant, appState.season);
    const photos = getPlantPhotos(plantId);
    const latestPhoto = photos.length > 0 ? photos[photos.length - 1] : null;
    const historyChron = (plant.history || []).slice();

    const healthChecks = historyChron.filter(function (h) { return h.type === 'health_check'; });
    const wateringRecords = historyChron.filter(function (h) { return h.type === 'watered'; });

    const body = document.getElementById('profile-modal-body');
    document.getElementById('profile-modal-title').textContent = plant.name;

    const photoHtml = latestPhoto
      ? '<img src="" data-photo-id="' + escapeHtml(latestPhoto.id) + '" alt="' + escapeHtml(plant.name) + '">'
      : getDefaultPlantSvg(plant.category);

    const photosStripHtml = photos.length > 0
      ? '<div class="profile-photos-strip">' +
        photos.map(function (ph) {
          return '<div title="' + escapeHtml(DateUtils.formatDisplay(ph.date)) + '">' +
            '<img src="" data-photo-id="' + escapeHtml(ph.id) + '" alt="' + escapeHtml(plant.name) + ' on ' + escapeHtml(ph.date) + '">' +
            '<div style="font-size:0.72rem;color:var(--text-muted);margin-top:0.2rem">' + escapeHtml(DateUtils.formatDisplay(ph.date)) + '</div>' +
            '</div>';
        }).join('') +
        '</div>'
      : '<p class="field-hint">No photographs uploaded for this plant yet.</p>';

    const symptomsHtml = healthChecks.length > 0
      ? '<ul class="timeline">' + healthChecks.slice().reverse().map(function (hc) {
        return '<li class="timeline-item">' +
          '<div class="timeline-head"><span class="timeline-date">' + escapeHtml(DateUtils.formatDisplay(hc.date)) + '</span>' +
          '<strong>' + escapeHtml((hc.symptoms || []).join(', ')) + '</strong></div>' +
          '<p class="timeline-detail">' + escapeHtml(hc.detail) + '</p>' +
          '</li>';
      }).join('') + '</ul>'
      : '<p class="field-hint">No symptom checks recorded yet.</p>';

    const wateringHtml = wateringRecords.length > 0
      ? '<ul class="timeline">' + wateringRecords.slice().reverse().map(function (wr) {
        return '<li class="timeline-item">' +
          '<div class="timeline-head"><span class="timeline-date">' + escapeHtml(DateUtils.formatDisplay(wr.date)) + '</span>' +
          '<strong>' + escapeHtml(wr.title) + '</strong></div>' +
          '<p class="timeline-detail">' + escapeHtml(wr.detail) + '</p>' +
          '</li>';
      }).join('') + '</ul>'
      : '<p class="field-hint">No watering records yet.</p>';

    const fullHistoryHtml = historyChron.length > 0
      ? '<ul class="timeline">' + historyChron.map(function (item) {
        return '<li class="timeline-item">' +
          '<div class="timeline-head"><span class="timeline-date">' + escapeHtml(DateUtils.formatDisplay(item.date)) + '</span>' +
          '<span class="badge badge-neutral">' + escapeHtml(item.type.replace('_', ' ')) + '</span>' +
          '<strong>' + escapeHtml(item.title) + '</strong></div>' +
          '<p class="timeline-detail">' + escapeHtml(item.detail) + '</p>' +
          '</li>';
      }).join('') + '</ul>'
      : '<p class="field-hint">No history entries recorded.</p>';

    body.innerHTML =
      '<div class="profile-hero">' +
      '<div class="profile-photo-box">' + photoHtml + '</div>' +
      '<div>' +
      '<div style="display:flex;gap:0.5rem;flex-wrap:wrap;align-items:center">' +
      '<span class="badge ' + snap.badgeClass + '">' + snap.status + '</span>' +
      '<span class="badge ' + health.badgeClass + '">' + escapeHtml(health.label) + ' (' + health.score + '/100)</span>' +
      '</div>' +
      '<div class="profile-specs">' +
      '<div class="spec-box"><span>Location</span><strong>' + escapeHtml(plant.location) + '</strong></div>' +
      '<div class="spec-box"><span>Category &amp; Sunlight</span><strong>' + escapeHtml(plant.category) + ' • ' + escapeHtml(plant.sunlight) + '</strong></div>' +
      '<div class="spec-box"><span>Last Watered</span><strong>' + escapeHtml(DateUtils.formatDisplay(plant.lastWateredDate)) + '</strong></div>' +
      '<div class="spec-box"><span>Next Watering (' + snap.adjustedDays + 'd seasonal)</span><strong>' + escapeHtml(DateUtils.formatDisplay(snap.nextWateringDate)) + ' (' + escapeHtml(snap.relativeLabel) + ')</strong></div>' +
      '</div>' +
      (plant.notes ? '<p style="font-size:0.88rem;color:var(--text-secondary);margin:0 0 0.85rem">' + escapeHtml(plant.notes) + '</p>' : '') +
      '<div class="header-actions">' +
      '<button type="button" class="btn btn-primary btn-sm" data-profile-action="water" data-id="' + escapeHtml(plant.id) + '">Mark as Watered</button>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-profile-action="soil" data-id="' + escapeHtml(plant.id) + '">Check Soil</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-profile-action="skip" data-id="' + escapeHtml(plant.id) + '">Skip (Rain/Humid)</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-profile-action="edit" data-id="' + escapeHtml(plant.id) + '">Edit</button>' +
      '<button type="button" class="btn btn-danger-outline btn-sm" data-profile-action="delete" data-id="' + escapeHtml(plant.id) + '">Delete</button>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div class="profile-section"><h4>Uploaded Photographs (' + photos.length + ')</h4>' + photosStripHtml + '</div>' +
      '<div class="profile-section"><h4>Symptom &amp; Health Checks (' + healthChecks.length + ')</h4>' + symptomsHtml + '</div>' +
      '<div class="profile-section"><h4>Watering Records (' + wateringRecords.length + ')</h4>' + wateringHtml + '</div>' +
      '<div class="profile-section"><h4>Full Chronological Care History</h4>' + fullHistoryHtml + '</div>';

    body.querySelectorAll('[data-profile-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const action = btn.getAttribute('data-profile-action');
        const id = btn.getAttribute('data-id');
        if (action === 'water') {
          handleMarkAsWatered(id);
          openPlantProfile(id);
        } else if (action === 'soil') {
          closeModal('modal-plant-profile');
          openCheckSoilModal(id);
        } else if (action === 'skip') {
          handleSkipWatering(id);
          openPlantProfile(id);
        } else if (action === 'edit') {
          closeModal('modal-plant-profile');
          openEditPlantModal(id);
        } else if (action === 'delete') {
          handleDeletePlant(id);
        }
      });
    });

    hydratePhotoImages(body);
    openModal('modal-plant-profile');
  }

  function openEditPlantModal(plantId) {
    const plant = findPlant(plantId);
    if (!plant) return;

    document.getElementById('edit-plant-id').value = plant.id;
    document.getElementById('edit-plant-name').value = plant.name;
    document.getElementById('edit-plant-location').value = plant.location;
    document.getElementById('edit-plant-category').value = plant.category;
    document.getElementById('edit-plant-sunlight').value = plant.sunlight;
    document.getElementById('edit-plant-frequency').value = plant.wateringFrequencyDays;
    document.getElementById('edit-plant-last-watered').value = plant.lastWateredDate;
    document.getElementById('edit-plant-notes').value = plant.notes || '';

    clearEditPhotoSelection();
    clearFormErrors(['err-edit-name', 'err-edit-location', 'err-edit-category', 'err-edit-frequency', 'err-edit-last-watered', 'err-edit-photo']);

    openModal('modal-edit-plant');
  }

  /* ==========================================================================
     PHOTO INPUT HELPERS (Preview, Validate, Replace, Cancel)
     ========================================================================== */

  function clearPreviewSlot(slotKey, inputId, wrapId, imgId, filenameId, errId) {
    if (pendingUploads[slotKey] && pendingUploads[slotKey].previewUrl && pendingUploads[slotKey].revokeOnClear) {
      URL.revokeObjectURL(pendingUploads[slotKey].previewUrl);
    }
    pendingUploads[slotKey] = null;

    const input = document.getElementById(inputId);
    if (input) input.value = '';
    const wrap = document.getElementById(wrapId);
    if (wrap) wrap.hidden = true;
    const img = document.getElementById(imgId);
    if (img) img.removeAttribute('src');
    const fname = document.getElementById(filenameId);
    if (fname) fname.textContent = '';
    if (errId) {
      const err = document.getElementById(errId);
      if (err) err.textContent = '';
    }
  }

  function clearAddPhotoSelection() {
    clearPreviewSlot('addPlant', 'plant-photo-input', 'add-photo-preview-wrap', 'add-photo-preview', 'add-photo-filename', 'err-plant-photo');
  }

  function clearEditPhotoSelection() {
    clearPreviewSlot('editPlant', 'edit-photo-input', 'edit-photo-preview-wrap', 'edit-photo-preview', 'edit-photo-filename', 'err-edit-photo');
  }

  function clearHcPhotoSelection() {
    clearPreviewSlot('healthCheck', 'hc-photo-input', 'hc-photo-preview-wrap', 'hc-photo-preview', 'hc-photo-filename', 'err-hc-photo');
    document.querySelectorAll('.existing-photo-btn').forEach(function (b) {
      b.classList.remove('is-selected');
    });
  }

  function clearJournalPhotoSelection() {
    clearPreviewSlot('journal', 'journal-photo-input', 'journal-photo-preview-wrap', 'journal-photo-preview', 'journal-photo-filename', 'err-journal-photo');
  }

  function bindFilePreview(slotKey, inputId, wrapId, imgId, filenameId, errId) {
    const input = document.getElementById(inputId);
    if (!input) return;

    input.addEventListener('change', function () {
      const errEl = document.getElementById(errId);
      if (errEl) errEl.textContent = '';

      const file = input.files && input.files[0];
      if (!file) {
        clearPreviewSlot(slotKey, inputId, wrapId, imgId, filenameId, errId);
        return;
      }

      const check = PhotoStorageService.validateFile(file);
      if (!check.valid) {
        if (errEl) errEl.textContent = check.error;
        input.value = '';
        return;
      }

      if (pendingUploads[slotKey] && pendingUploads[slotKey].previewUrl && pendingUploads[slotKey].revokeOnClear) {
        URL.revokeObjectURL(pendingUploads[slotKey].previewUrl);
      }

      const previewUrl = URL.createObjectURL(file);
      pendingUploads[slotKey] = {
        mode: 'new',
        file: file,
        previewUrl: previewUrl,
        revokeOnClear: true
      };

      document.getElementById(imgId).src = previewUrl;
      document.getElementById(filenameId).textContent = file.name + ' (' + Math.round(file.size / 1024) + ' KB)';
      document.getElementById(wrapId).hidden = false;

      if (slotKey === 'healthCheck') {
        document.querySelectorAll('.existing-photo-btn').forEach(function (b) {
          b.classList.remove('is-selected');
        });
      }
    });
  }

  async function saveNewPhotoRecord(plantId, file, observation, reportedSymptoms, source) {
    const photoId = generateId('photo');
    const saveResult = await PhotoStorageService.saveBlob(photoId, file);
    if (!saveResult.ok) {
      showStorageWarning(saveResult.error);
      return null;
    }

    const today = DateUtils.todayKey();
    const record = {
      id: photoId,
      plantId: plantId,
      date: today,
      createdAtMs: Date.now(),
      filename: file.name || 'plant-photo.jpg',
      observation: observation || '',
      reportedSymptoms: Array.isArray(reportedSymptoms) ? reportedSymptoms : [],
      source: source || 'journal'
    };

    appState.photos.push(record);
    return record;
  }

  /* ==========================================================================
     FORM VALIDATION HELPERS
     ========================================================================== */

  function clearFormErrors(ids) {
    ids.forEach(function (id) {
      const el = document.getElementById(id);
      if (el) el.textContent = '';
    });
  }

  function validatePlantFields(fields) {
    const errors = {};
    if (!fields.name || !fields.name.trim()) {
      errors.name = 'Please enter a plant name.';
    }
    if (!fields.location || !fields.location.trim()) {
      errors.location = 'Please enter where the plant is placed.';
    }
    if (!fields.category) {
      errors.category = 'Please choose a plant category.';
    }
    if (DATA.SUNLIGHT_LEVELS.indexOf(fields.sunlight) === -1) {
      errors.sunlight = 'Please select a sunlight requirement.';
    }
    const freq = Number(fields.wateringFrequencyDays);
    if (!Number.isInteger(freq) || freq < 1 || freq > 180) {
      errors.frequency = 'Enter a whole number between 1 and 180 days.';
    }
    const parsedDate = DateUtils.parseLocalDate(fields.lastWateredDate);
    if (!parsedDate) {
      errors.lastWatered = 'Please select a valid last watered date.';
    } else if (DateUtils.diffDays(DateUtils.todayKey(), fields.lastWateredDate) > 0) {
      errors.lastWatered = 'Last watered date cannot be in the future.';
    }

    return errors;
  }

  /* ==========================================================================
     RENDERING: DASHBOARD
     ========================================================================== */

  function renderDashboard() {
    const plants = appState.plants;
    let healthyCount = 0;
    let attentionCount = 0;
    let overdueCount = 0;
    let upcomingCount = 0;

    const annotated = plants.map(function (plant) {
      const snap = WateringEngine.getSnapshot(plant, appState.season);
      const health = WateringEngine.computeHealthIndicator(plant, appState.season);

      if (health.label === 'Happy plant') healthyCount += 1;
      else attentionCount += 1;

      if (snap.status === 'OVERDUE') overdueCount += 1;
      else if (snap.status === 'UPCOMING') upcomingCount += 1;

      return { plant: plant, snap: snap, health: health };
    });

    document.getElementById('stat-total-plants').textContent = String(plants.length);
    document.getElementById('stat-healthy-plants').textContent = String(healthyCount);
    document.getElementById('stat-attention-plants').textContent = String(attentionCount);
    document.getElementById('stat-overdue-plants').textContent = String(overdueCount);
    document.getElementById('stat-upcoming-plants').textContent = String(upcomingCount);

    // Needs Attention Today: OVERDUE first, then WATER TODAY
    const dueList = annotated
      .filter(function (item) {
        return item.snap.status === 'OVERDUE' || item.snap.status === 'WATER TODAY';
      })
      .sort(function (a, b) {
        return a.snap.daysRemaining - b.snap.daysRemaining;
      });

    const attentionContainer = document.getElementById('dashboard-attention-list');
    if (dueList.length === 0) {
      attentionContainer.innerHTML =
        '<div class="empty-state" style="padding:1.25rem">' +
        '<h4>All Caught Up Today</h4>' +
        '<p>No plants are overdue or due for watering today. Check your upcoming schedule anytime.</p>' +
        '</div>';
    } else {
      attentionContainer.innerHTML = dueList.map(function (item) {
        const p = item.plant;
        const s = item.snap;
        const latestPhoto = getLatestPlantPhoto(p.id);
        const rowClass = s.status === 'OVERDUE' ? 'is-overdue' : 'is-today';
        const thumbHtml = latestPhoto
          ? '<img class="thumb-sm" src="" data-photo-id="' + escapeHtml(latestPhoto.id) + '" alt="' + escapeHtml(p.name) + '">'
          : '<div class="thumb-sm" style="display:flex;align-items:center;justify-content:center;padding:4px">' + getDefaultPlantSvg(p.category) + '</div>';

        return (
          '<div class="attention-row ' + rowClass + '">' +
          '<div class="attention-info">' +
          thumbHtml +
          '<div>' +
          '<h4 class="attention-title">' + escapeHtml(p.name) + ' <span class="badge ' + s.badgeClass + '">' + s.status + '</span></h4>' +
          '<p class="attention-meta">' + escapeHtml(p.location) + ' • ' + escapeHtml(s.relativeLabel) + ' • Last watered ' + escapeHtml(DateUtils.formatDisplay(p.lastWateredDate)) + '</p>' +
          '</div>' +
          '</div>' +
          '<div class="attention-actions">' +
          '<button type="button" class="btn btn-primary btn-sm" data-care-action="water" data-id="' + escapeHtml(p.id) + '">Mark as Watered</button>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-care-action="soil" data-id="' + escapeHtml(p.id) + '">Check Soil</button>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-care-action="skip" data-id="' + escapeHtml(p.id) + '">Skip (Rain/Humid)</button>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-care-action="view" data-id="' + escapeHtml(p.id) + '">Details</button>' +
          '</div>' +
          '</div>'
        );
      }).join('');
      bindCareButtons(attentionContainer);
      hydratePhotoImages(attentionContainer);
    }

    // Upcoming Watering Reminders
    const upcomingList = annotated
      .filter(function (item) { return item.snap.status === 'UPCOMING'; })
      .sort(function (a, b) { return a.snap.daysRemaining - b.snap.daysRemaining; })
      .slice(0, 5);

    const upcomingEl = document.getElementById('dashboard-upcoming-list');
    upcomingEl.innerHTML = upcomingList.length === 0
      ? '<p class="field-hint">No upcoming reminders scheduled.</p>'
      : upcomingList.map(function (item) {
        return (
          '<div class="compact-item">' +
          '<div class="compact-item-main">' +
          '<span class="compact-item-title">' + escapeHtml(item.plant.name) + '</span>' +
          '<span class="compact-item-sub">' + escapeHtml(DateUtils.formatDisplay(item.snap.nextWateringDate)) + ' (' + escapeHtml(item.snap.relativeLabel) + ')</span>' +
          '</div>' +
          '<span class="badge badge-upcoming">UPCOMING</span>' +
          '</div>'
        );
      }).join('');

    // Recently Added Plants
    const recentPlants = plants.slice().sort(function (a, b) {
      return DateUtils.diffDays(a.createdAt, b.createdAt);
    }).slice(0, 5);

    const recentPlantsEl = document.getElementById('dashboard-recent-plants');
    recentPlantsEl.innerHTML = recentPlants.length === 0
      ? '<p class="field-hint">No plants added yet.</p>'
      : recentPlants.map(function (p) {
        return (
          '<div class="compact-item">' +
          '<div class="compact-item-main">' +
          '<span class="compact-item-title">' + escapeHtml(p.name) + '</span>' +
          '<span class="compact-item-sub">' + escapeHtml(p.location) + ' • Added ' + escapeHtml(DateUtils.formatDisplay(p.createdAt)) + '</span>' +
          '</div>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-care-action="view" data-id="' + escapeHtml(p.id) + '">View</button>' +
          '</div>'
        );
      }).join('');
    bindCareButtons(recentPlantsEl);

    // Recently Uploaded Photos
    const recentPhotos = appState.photos.slice().sort(function (a, b) {
      return b.createdAtMs - a.createdAtMs;
    }).slice(0, 4);

    const recentPhotosEl = document.getElementById('dashboard-recent-photos');
    if (recentPhotos.length === 0) {
      recentPhotosEl.innerHTML =
        '<p class="field-hint" style="grid-column:1/-1">No photographs uploaded yet. Upload photos when adding a plant, checking health, or in the Photo Journal.</p>';
    } else {
      recentPhotosEl.innerHTML = recentPhotos.map(function (ph) {
        const plant = findPlant(ph.plantId);
        return (
          '<button type="button" class="mini-photo-card" data-open-plant="' + escapeHtml(ph.plantId) + '">' +
          '<img src="" data-photo-id="' + escapeHtml(ph.id) + '" alt="' + escapeHtml(plant ? plant.name : 'Plant') + '">' +
          '<div class="mini-photo-caption">' +
          '<strong>' + escapeHtml(plant ? plant.name : 'Unknown plant') + '</strong>' +
          '<span>' + escapeHtml(DateUtils.formatDisplay(ph.date)) + '</span>' +
          '</div>' +
          '</button>'
        );
      }).join('');
      recentPhotosEl.querySelectorAll('[data-open-plant]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          openPlantProfile(btn.getAttribute('data-open-plant'));
        });
      });
      hydratePhotoImages(recentPhotosEl);
    }
  }

  /* ==========================================================================
     RENDERING: MY PLANTS & FILTERS
     ========================================================================== */

  function populateLocationFilterOptions() {
    const locSelect = document.getElementById('filter-location');
    if (!locSelect) return;
    const prev = locSelect.value || 'all';
    const locations = [];

    appState.plants.forEach(function (p) {
      if (p.location && locations.indexOf(p.location) === -1) {
        locations.push(p.location);
      }
    });
    locations.sort();

    locSelect.innerHTML = '<option value="all">All locations</option>' +
      locations.map(function (loc) {
        return '<option value="' + escapeHtml(loc) + '">' + escapeHtml(loc) + '</option>';
      }).join('');

    if (locations.indexOf(prev) !== -1) {
      locSelect.value = prev;
    }
  }

  function renderMyPlants() {
    populateLocationFilterOptions();

    const searchVal = (document.getElementById('filter-search').value || '').trim().toLowerCase();
    const locVal = document.getElementById('filter-location').value;
    const waterVal = document.getElementById('filter-watering').value;
    const sunVal = document.getElementById('filter-sunlight').value;
    const healthVal = document.getElementById('filter-health').value;

    const filtered = appState.plants
      .map(function (plant) {
        return {
          plant: plant,
          snap: WateringEngine.getSnapshot(plant, appState.season),
          health: WateringEngine.computeHealthIndicator(plant, appState.season)
        };
      })
      .filter(function (item) {
        if (searchVal && item.plant.name.toLowerCase().indexOf(searchVal) === -1) return false;
        if (locVal !== 'all' && item.plant.location !== locVal) return false;
        if (waterVal !== 'all' && item.snap.status !== waterVal) return false;
        if (sunVal !== 'all' && item.plant.sunlight !== sunVal) return false;
        if (healthVal !== 'all' && item.health.label !== healthVal) return false;
        return true;
      });

    const countBar = document.getElementById('my-plants-count-bar');
    countBar.textContent = 'Showing ' + filtered.length + ' of ' + appState.plants.length + ' plant(s).';

    const grid = document.getElementById('my-plants-grid');
    if (appState.plants.length === 0) {
      grid.innerHTML =
        '<div class="panel empty-state" style="grid-column:1/-1">' +
        '<h4>No Plants Registered Yet</h4>' +
        '<p>Add your first plant to start receiving smart watering reminders and tracking its care history.</p>' +
        '<button type="button" class="btn btn-primary" data-nav="add-plant">+ Add First Plant</button>' +
        '</div>';
      grid.querySelectorAll('[data-nav]').forEach(function (btn) {
        btn.addEventListener('click', function () { navigateTo(btn.getAttribute('data-nav')); });
      });
      return;
    }

    if (filtered.length === 0) {
      grid.innerHTML =
        '<div class="panel empty-state" style="grid-column:1/-1">' +
        '<h4>No Plants Match Your Filters</h4>' +
        '<p>Try clearing one or more filters or searching for a different plant name.</p>' +
        '</div>';
      return;
    }

    grid.innerHTML = filtered.map(function (item) {
      const p = item.plant;
      const s = item.snap;
      const h = item.health;
      const latestPhoto = getLatestPlantPhoto(p.id);
      const mediaHtml = latestPhoto
        ? '<img src="" data-photo-id="' + escapeHtml(latestPhoto.id) + '" alt="' + escapeHtml(p.name) + '">'
        : getDefaultPlantSvg(p.category);

      return (
        '<article class="plant-card">' +
        '<div class="plant-card-media">' +
        mediaHtml +
        '<span class="badge ' + s.badgeClass + ' plant-card-status-float">' + s.status + '</span>' +
        '<span class="plant-card-sun-float">' + escapeHtml(p.sunlight) + ' Sun</span>' +
        '</div>' +
        '<div class="plant-card-body">' +
        '<div class="plant-card-head">' +
        '<div>' +
        '<h3 class="plant-card-title">' + escapeHtml(p.name) + '</h3>' +
        '<p class="plant-card-location">' + escapeHtml(p.location) + ' • ' + escapeHtml(p.category) + '</p>' +
        '</div>' +
        '<span class="badge ' + h.badgeClass + '">' + escapeHtml(h.label) + '</span>' +
        '</div>' +
        '<div class="plant-dates-row">' +
        '<div><span>Last Watered</span><strong>' + escapeHtml(DateUtils.formatDisplay(p.lastWateredDate)) + '</strong></div>' +
        '<div><span>Next Watering</span><strong>' + escapeHtml(DateUtils.formatDisplay(s.nextWateringDate)) + '</strong></div>' +
        '</div>' +
        '<div class="health-bar-box">' +
        '<div class="health-bar-header"><span>Watering Health Score</span><span>' + h.score + '/100</span></div>' +
        '<div class="health-track"><div class="health-fill ' + h.barClass + '" style="width:' + h.score + '%"></div></div>' +
        '</div>' +
        '<div class="plant-card-actions">' +
        '<button type="button" class="btn btn-primary btn-sm" data-care-action="water" data-id="' + escapeHtml(p.id) + '">Watered</button>' +
        '<button type="button" class="btn btn-secondary btn-sm" data-care-action="soil" data-id="' + escapeHtml(p.id) + '">Check Soil</button>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-care-action="skip" data-id="' + escapeHtml(p.id) + '">Skip</button>' +
        '</div>' +
        '<div class="plant-card-secondary-actions">' +
        '<button type="button" class="btn btn-link btn-sm" data-care-action="view" data-id="' + escapeHtml(p.id) + '">View Details</button>' +
        '<div style="display:flex;gap:0.35rem">' +
        '<button type="button" class="btn btn-ghost btn-sm" data-care-action="edit" data-id="' + escapeHtml(p.id) + '">Edit</button>' +
        '<button type="button" class="btn btn-danger-outline btn-sm" data-care-action="delete" data-id="' + escapeHtml(p.id) + '">Delete</button>' +
        '</div>' +
        '</div>' +
        '</div>' +
        '</article>'
      );
    }).join('');

    bindCareButtons(grid);
    hydratePhotoImages(grid);
  }

  function bindCareButtons(containerEl) {
    containerEl.querySelectorAll('[data-care-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const action = btn.getAttribute('data-care-action');
        const id = btn.getAttribute('data-id');
        if (action === 'water') handleMarkAsWatered(id);
        else if (action === 'soil') openCheckSoilModal(id);
        else if (action === 'skip') handleSkipWatering(id);
        else if (action === 'view') openPlantProfile(id);
        else if (action === 'edit') openEditPlantModal(id);
        else if (action === 'delete') handleDeletePlant(id);
      });
    });
  }

  /* ==========================================================================
     RENDERING: WATERING SCHEDULE
     ========================================================================== */

  function renderWateringSchedule() {
    const season = DATA.SEASON_CONFIG[appState.season] || DATA.SEASON_CONFIG.standard;
    document.getElementById('schedule-season-badge').textContent = season.label;
    document.getElementById('schedule-season-explanation').textContent = season.description;

    const groups = {
      OVERDUE: [],
      'WATER TODAY': [],
      UPCOMING: []
    };

    appState.plants.forEach(function (p) {
      const snap = WateringEngine.getSnapshot(p, appState.season);
      groups[snap.status].push({ plant: p, snap: snap });
    });

    groups.OVERDUE.sort(function (a, b) { return a.snap.daysRemaining - b.snap.daysRemaining; });
    groups.UPCOMING.sort(function (a, b) { return a.snap.daysRemaining - b.snap.daysRemaining; });

    const meta = [
      { key: 'OVERDUE', title: 'Overdue', badge: 'badge-overdue', empty: 'No overdue plants.' },
      { key: 'WATER TODAY', title: 'Water Today', badge: 'badge-today', empty: 'No plants due today.' },
      { key: 'UPCOMING', title: 'Upcoming', badge: 'badge-upcoming', empty: 'No upcoming plants.' }
    ];

    const container = document.getElementById('watering-schedule-groups');
    container.innerHTML = meta.map(function (group) {
      const rows = groups[group.key];
      const listHtml = rows.length === 0
        ? '<p class="field-hint">' + group.empty + '</p>'
        : '<div class="schedule-list">' + rows.map(function (item) {
          const p = item.plant;
          const s = item.snap;
          return (
            '<div class="schedule-row">' +
            '<div>' +
            '<strong>' + escapeHtml(p.name) + '</strong> <span class="badge ' + s.badgeClass + '">' + s.status + '</span>' +
            '<div class="attention-meta">' +
            escapeHtml(p.location) + ' • Base: ' + s.baseDays + 'd | Seasonal: ' + s.adjustedDays + 'd • ' +
            'Next: ' + escapeHtml(DateUtils.formatDisplay(s.nextWateringDate)) + ' (' + escapeHtml(s.relativeLabel) + ')' +
            (s.isPostponed ? ' • <em>' + escapeHtml(s.postponeReason) + '</em>' : '') +
            '</div>' +
            '</div>' +
            '<div class="attention-actions">' +
            '<button type="button" class="btn btn-primary btn-sm" data-care-action="water" data-id="' + escapeHtml(p.id) + '">Mark as Watered</button>' +
            '<button type="button" class="btn btn-secondary btn-sm" data-care-action="soil" data-id="' + escapeHtml(p.id) + '">Check Soil</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-care-action="skip" data-id="' + escapeHtml(p.id) + '">Skip (Rain/Humid)</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-care-action="view" data-id="' + escapeHtml(p.id) + '">Profile</button>' +
            '</div>' +
            '</div>'
          );
        }).join('') + '</div>';

      return (
        '<section class="schedule-group-card">' +
        '<div class="schedule-group-head">' +
        '<h3 class="panel-title">' + group.title + '</h3>' +
        '<span class="badge ' + group.badge + '">' + rows.length + '</span>' +
        '</div>' +
        listHtml +
        '</section>'
      );
    }).join('');

    bindCareButtons(container);
  }

  /* ==========================================================================
     RENDERING: PLANT HEALTH CHECK
     ========================================================================== */

  function populatePlantSelects() {
    const optionsHtml = appState.plants.map(function (p) {
      return '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.name) + ' (' + escapeHtml(p.location) + ')</option>';
    }).join('');

    const selectIds = [
      { id: 'hc-plant-select', placeholder: '-- Choose a plant --' },
      { id: 'journal-plant-select', placeholder: '-- Choose a plant --' },
      { id: 'journal-filter-plant', placeholder: 'All plants', value: 'all' },
      { id: 'compare-plant-select', placeholder: 'All plants with photos', value: 'all' },
      { id: 'history-plant-filter', placeholder: 'All plants', value: 'all' }
    ];

    selectIds.forEach(function (cfg) {
      const sel = document.getElementById(cfg.id);
      if (!sel) return;
      const prev = sel.value;
      const firstVal = cfg.value || '';
      sel.innerHTML = '<option value="' + firstVal + '">' + cfg.placeholder + '</option>' + optionsHtml;
      if (prev && Array.from(sel.options).some(function (opt) { return opt.value === prev; })) {
        sel.value = prev;
      }
    });
  }

  function renderHealthCheckContext() {
    const plantId = document.getElementById('hc-plant-select').value;
    const contextEl = document.getElementById('hc-plant-context');
    const existingWrap = document.getElementById('hc-existing-photos-wrap');
    const existingStrip = document.getElementById('hc-existing-photos');

    if (!plantId) {
      contextEl.hidden = true;
      existingWrap.hidden = true;
      return;
    }

    const plant = findPlant(plantId);
    if (!plant) return;

    const snap = WateringEngine.getSnapshot(plant, appState.season);
    const waterings7d = WateringEngine.countRecentWaterings(plant, 7);

    contextEl.hidden = false;
    contextEl.innerHTML =
      '<strong>Watering Context:</strong> ' + escapeHtml(snap.status) + ' (' + escapeHtml(snap.relativeLabel) + ') • ' +
      '<strong>' + waterings7d + '</strong> watering record(s) in the last 7 days • ' +
      'Sunlight: ' + escapeHtml(plant.sunlight);

    const photos = getPlantPhotos(plantId);
    if (photos.length === 0) {
      existingWrap.hidden = true;
      existingStrip.innerHTML = '';
    } else {
      existingWrap.hidden = false;
      existingStrip.innerHTML = photos.map(function (ph) {
        const selected = pendingUploads.healthCheck &&
          pendingUploads.healthCheck.mode === 'existing' &&
          pendingUploads.healthCheck.photoId === ph.id;
        return (
          '<button type="button" class="existing-photo-btn ' + (selected ? 'is-selected' : '') + '" ' +
          'data-pick-existing-photo="' + escapeHtml(ph.id) + '" title="Saved ' + escapeHtml(DateUtils.formatDisplay(ph.date)) + '">' +
          '<img src="" data-photo-id="' + escapeHtml(ph.id) + '" alt="Saved photo from ' + escapeHtml(ph.date) + '">' +
          '</button>'
        );
      }).join('');

      existingStrip.querySelectorAll('[data-pick-existing-photo]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          const pickedId = btn.getAttribute('data-pick-existing-photo');
          const phObj = appState.photos.find(function (x) { return x.id === pickedId; });
          if (!phObj) return;

          PhotoStorageService.getPhotoUrl(pickedId).then(function (url) {
            pendingUploads.healthCheck = {
              mode: 'existing',
              photoId: pickedId,
              previewUrl: url,
              revokeOnClear: false
            };
            document.getElementById('hc-photo-input').value = '';
            document.getElementById('hc-photo-preview').src = url;
            document.getElementById('hc-photo-filename').textContent = 'Existing photo (' + DateUtils.formatDisplay(phObj.date) + ')';
            document.getElementById('hc-photo-preview-wrap').hidden = false;
            renderHealthCheckContext();
          });
        });
      });

      hydratePhotoImages(existingStrip);
    }
  }

  function renderSymptomCheckboxes() {
    const grid = document.getElementById('hc-symptoms-grid');
    if (!grid || grid.children.length > 0) return;

    grid.innerHTML = DATA.SYMPTOM_CATALOG.map(function (sym) {
      return (
        '<label class="symptom-option">' +
        '<input type="checkbox" name="hc-symptom" value="' + escapeHtml(sym.id) + '">' +
        '<span>' +
        '<span class="symptom-label-title">' + escapeHtml(sym.label) + '</span>' +
        '<span class="symptom-label-desc">' + escapeHtml(sym.description) + '</span>' +
        '</span>' +
        '</label>'
      );
    }).join('');

    grid.querySelectorAll('input[type="checkbox"]').forEach(function (cb) {
      cb.addEventListener('change', function () {
        cb.closest('.symptom-option').classList.toggle('is-checked', cb.checked);
      });
    });
  }

  /* ==========================================================================
     RENDERING: PHOTO JOURNAL & COMPARISON
     ========================================================================== */

  function renderPhotoJournal() {
    const filterPlantId = document.getElementById('journal-filter-plant').value || 'all';
    const gallery = document.getElementById('journal-gallery');

    const photos = appState.photos
      .filter(function (ph) {
        return filterPlantId === 'all' || ph.plantId === filterPlantId;
      })
      .slice()
      .sort(function (a, b) {
        return b.createdAtMs - a.createdAtMs;
      });

    if (photos.length === 0) {
      gallery.innerHTML =
        '<div class="empty-state" style="grid-column:1/-1">' +
        '<h4>No Photographs Found</h4>' +
        '<p>Upload a plant photograph above, when adding a plant, or during a Plant Health Check to build your visual growth journal.</p>' +
        '</div>';
    } else {
      gallery.innerHTML = photos.map(function (ph) {
        const plant = findPlant(ph.plantId);
        const symText = (ph.reportedSymptoms && ph.reportedSymptoms.length > 0)
          ? ph.reportedSymptoms.join(', ')
          : '';
        return (
          '<article class="journal-card">' +
          '<img src="" data-photo-id="' + escapeHtml(ph.id) + '" alt="' + escapeHtml(plant ? plant.name : 'Plant photo') + '">' +
          '<div class="journal-card-body">' +
          '<strong>' + escapeHtml(plant ? plant.name : 'Removed plant') + '</strong>' +
          '<span class="journal-card-meta">Uploaded: ' + escapeHtml(DateUtils.formatDisplay(ph.date)) + '</span>' +
          (ph.observation ? '<p class="journal-card-obs">' + escapeHtml(ph.observation) + '</p>' : '') +
          (symText ? '<div><span class="badge badge-today">Symptoms: ' + escapeHtml(symText) + '</span></div>' : '') +
          '<div class="journal-card-actions">' +
          (plant ? '<button type="button" class="btn btn-link btn-sm" data-care-action="view" data-id="' + escapeHtml(plant.id) + '">Plant Profile</button>' : '<span></span>') +
          '<button type="button" class="btn btn-danger-outline btn-sm" data-delete-photo="' + escapeHtml(ph.id) + '">Delete</button>' +
          '</div>' +
          '</div>' +
          '</article>'
        );
      }).join('');

      bindCareButtons(gallery);
      gallery.querySelectorAll('[data-delete-photo]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          const phId = btn.getAttribute('data-delete-photo');
          openConfirmModal('Delete Photograph', 'Remove this photograph from your Photo Journal?', function () {
            PhotoStorageService.deleteBlob(phId);
            appState.photos = appState.photos.filter(function (x) { return x.id !== phId; });
            persistState();
            renderAll();
            showToast('Photograph deleted.');
          });
        });
      });
      hydratePhotoImages(gallery);
    }

    renderPhotoComparison();
  }

  function renderPhotoComparison() {
    const comparePlantId = document.getElementById('compare-plant-select').value || 'all';
    const oldSel = document.getElementById('compare-photo-old');
    const newSel = document.getElementById('compare-photo-new');
    const stage = document.getElementById('compare-stage');

    const pool = appState.photos
      .filter(function (ph) {
        return comparePlantId === 'all' || ph.plantId === comparePlantId;
      })
      .slice()
      .sort(function (a, b) {
        return a.createdAtMs - b.createdAtMs;
      });

    if (pool.length < 2) {
      oldSel.innerHTML = '<option value="">Need at least 2 photos</option>';
      newSel.innerHTML = '<option value="">Need at least 2 photos</option>';
      stage.innerHTML =
        '<div class="empty-state" style="grid-column:1/-1;padding:1.25rem">' +
        '<p>Upload at least two photographs (for example, on different days) to compare plant growth side by side.</p>' +
        '</div>';
      return;
    }

    const prevOld = oldSel.value;
    const prevNew = newSel.value;

    const opts = pool.map(function (ph, idx) {
      const p = findPlant(ph.plantId);
      const label = (p ? p.name : 'Plant') + ' – ' + DateUtils.formatDisplay(ph.date) + ' (#' + (idx + 1) + ')';
      return '<option value="' + escapeHtml(ph.id) + '">' + escapeHtml(label) + '</option>';
    }).join('');

    oldSel.innerHTML = opts;
    newSel.innerHTML = opts;

    oldSel.value = pool.some(function (x) { return x.id === prevOld; }) ? prevOld : pool[0].id;
    newSel.value = pool.some(function (x) { return x.id === prevNew; }) ? prevNew : pool[pool.length - 1].id;

    renderCompareStage();
  }

  function renderCompareStage() {
    const oldId = document.getElementById('compare-photo-old').value;
    const newId = document.getElementById('compare-photo-new').value;
    const stage = document.getElementById('compare-stage');

    const oldPh = appState.photos.find(function (x) { return x.id === oldId; });
    const newPh = appState.photos.find(function (x) { return x.id === newId; });

    if (!oldPh || !newPh) {
      stage.innerHTML = '';
      return;
    }

    const buildCard = function (ph, heading) {
      const p = findPlant(ph.plantId);
      const syms = ph.reportedSymptoms && ph.reportedSymptoms.length ? ph.reportedSymptoms.join(', ') : 'None';
      return (
        '<div class="compare-card">' +
        '<img src="" data-photo-id="' + escapeHtml(ph.id) + '" alt="' + escapeHtml(heading) + '">' +
        '<div class="compare-card-body">' +
        '<strong>' + escapeHtml(heading) + ': ' + escapeHtml(p ? p.name : 'Plant') + '</strong>' +
        '<div class="journal-card-meta">' + escapeHtml(DateUtils.formatDisplay(ph.date)) + '</div>' +
        '<p><strong>Observation:</strong> ' + escapeHtml(ph.observation || 'No notes recorded') + '</p>' +
        '<p><strong>Symptoms:</strong> ' + escapeHtml(syms) + '</p>' +
        '</div>' +
        '</div>'
      );
    };

    stage.innerHTML = buildCard(oldPh, 'Older Photo') + buildCard(newPh, 'Newer Photo');
    hydratePhotoImages(stage);
  }

  /* ==========================================================================
     RENDERING: PLANT HISTORY
     ========================================================================== */

  function renderPlantHistory() {
    const filterId = document.getElementById('history-plant-filter').value || 'all';
    const order = document.getElementById('history-order-select').value || 'asc';
    const container = document.getElementById('plant-history-list');

    const plants = appState.plants.filter(function (p) {
      return filterId === 'all' || p.id === filterId;
    });

    if (plants.length === 0) {
      container.innerHTML =
        '<div class="panel empty-state">' +
        '<h4>No Plant History Available</h4>' +
        '<p>Add a plant to begin recording watering dates, soil checks, photos, and health checks.</p>' +
        '</div>';
      return;
    }

    // Open first plant by default if none explicitly toggled yet
    if (expandedHistoryIds.size === 0 && plants.length > 0) {
      expandedHistoryIds.add(plants[0].id);
    }

    container.innerHTML = plants.map(function (plant) {
      const isExpanded = expandedHistoryIds.has(plant.id);
      const rawHistory = Array.isArray(plant.history) ? plant.history.slice() : [];
      const entries = order === 'desc' ? rawHistory.reverse() : rawHistory;

      const timelineHtml = entries.length === 0
        ? '<p class="field-hint">No care records logged yet.</p>'
        : '<ul class="timeline">' + entries.map(function (entry) {
          const symptomsText = entry.symptoms && entry.symptoms.length
            ? '<div style="margin-top:0.25rem;font-size:0.82rem"><strong>Symptoms:</strong> ' + escapeHtml(entry.symptoms.join(', ')) + '</div>'
            : '';
          const causesText = entry.causes && entry.causes.length
            ? '<div style="margin-top:0.2rem;font-size:0.82rem"><strong>Possible causes:</strong> ' + escapeHtml(entry.causes.join(', ')) + '</div>'
            : '';
          const obsText = entry.observation
            ? '<div style="margin-top:0.2rem;font-size:0.82rem"><strong>Observation:</strong> ' + escapeHtml(entry.observation) + '</div>'
            : '';
          const thumb = entry.photoId
            ? '<img class="timeline-thumb" src="" data-photo-id="' + escapeHtml(entry.photoId) + '" alt="Logged plant photo">'
            : '';

          return (
            '<li class="timeline-item">' +
            '<div class="timeline-head">' +
            '<span class="timeline-date">' + escapeHtml(DateUtils.formatDisplay(entry.date)) + '</span>' +
            '<span class="badge badge-neutral">' + escapeHtml(entry.type.replace('_', ' ')) + '</span>' +
            '<strong>' + escapeHtml(entry.title) + '</strong>' +
            '</div>' +
            '<p class="timeline-detail">' + escapeHtml(entry.detail) + '</p>' +
            symptomsText + causesText + obsText + thumb +
            '</li>'
          );
        }).join('') + '</ul>';

      return (
        '<article class="history-card">' +
        '<button type="button" class="history-toggle" data-toggle-history="' + escapeHtml(plant.id) + '" aria-expanded="' + String(isExpanded) + '">' +
        '<div>' +
        '<strong>' + escapeHtml(plant.name) + '</strong> ' +
        '<span class="history-toggle-meta">• ' + escapeHtml(plant.location) + ' • Added ' + escapeHtml(DateUtils.formatDisplay(plant.createdAt)) + ' • ' + entries.length + ' record(s)</span>' +
        '</div>' +
        '<span class="badge badge-neutral">' + (isExpanded ? 'Collapse' : 'Expand') + '</span>' +
        '</button>' +
        '<div class="history-body"' + (isExpanded ? '' : ' hidden') + '>' +
        timelineHtml +
        '</div>' +
        '</article>'
      );
    }).join('');

    container.querySelectorAll('[data-toggle-history]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const id = btn.getAttribute('data-toggle-history');
        if (expandedHistoryIds.has(id)) expandedHistoryIds.delete(id);
        else expandedHistoryIds.add(id);
        renderPlantHistory();
      });
    });

    hydratePhotoImages(container);
  }

  /* ==========================================================================
     GLOBAL RENDER ORCHESTRATOR
     ========================================================================== */

  function renderSidebarMeta() {
    document.getElementById('nav-plant-count').textContent = String(appState.plants.length);

    const dueCount = appState.plants.filter(function (p) {
      const s = WateringEngine.getSnapshot(p, appState.season).status;
      return s === 'OVERDUE' || s === 'WATER TODAY';
    }).length;

    const dueBadge = document.getElementById('nav-due-count');
    dueBadge.textContent = String(dueCount);
    dueBadge.hidden = dueCount === 0;

    const season = DATA.SEASON_CONFIG[appState.season] || DATA.SEASON_CONFIG.standard;
    document.getElementById('sidebar-season-select').value = season.id;
    document.getElementById('schedule-season-select').value = season.id;
    document.getElementById('sidebar-season-note').textContent =
      season.description + ' Approximate starting guidance, not live weather.';
  }

  function renderAll() {
    renderSidebarMeta();
    populatePlantSelects();

    if (activeSection === 'dashboard') renderDashboard();
    else if (activeSection === 'my-plants') renderMyPlants();
    else if (activeSection === 'watering-schedule') renderWateringSchedule();
    else if (activeSection === 'health-check') renderHealthCheckContext();
    else if (activeSection === 'photo-journal') renderPhotoJournal();
    else if (activeSection === 'plant-history') renderPlantHistory();
  }

  /* ==========================================================================
     EVENT WIRING & INITIALIZATION
     ========================================================================== */

  function populateStaticDropdowns() {
    // Preset dropdown (12 required presets)
    const presetSel = document.getElementById('plant-preset');
    DATA.PLANT_PRESETS.forEach(function (preset) {
      const opt = document.createElement('option');
      opt.value = preset.id;
      opt.textContent = preset.name + ' (' + preset.sunlight + ' sun, every ' + preset.wateringIntervalDays + 'd)';
      presetSel.appendChild(opt);
    });

    // Category dropdowns (Add & Edit)
    ['plant-category', 'edit-plant-category'].forEach(function (selId) {
      const sel = document.getElementById(selId);
      if (!sel) return;
      sel.innerHTML = '<option value="">-- Select category --</option>' +
        DATA.PLANT_CATEGORIES.map(function (cat) {
          return '<option value="' + escapeHtml(cat) + '">' + escapeHtml(cat) + '</option>';
        }).join('');
    });

    // Default last watered date to today
    const lastWateredInput = document.getElementById('plant-last-watered');
    if (lastWateredInput) {
      lastWateredInput.value = DateUtils.todayKey();
      lastWateredInput.max = DateUtils.todayKey();
    }
    const editLastWateredInput = document.getElementById('edit-plant-last-watered');
    if (editLastWateredInput) {
      editLastWateredInput.max = DateUtils.todayKey();
    }
  }

  function setupEventListeners() {
    // Navigation buttons
    document.querySelectorAll('[data-nav]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        navigateTo(btn.getAttribute('data-nav'));
      });
    });

    // Mobile drawer controls
    document.getElementById('mobile-menu-toggle').addEventListener('click', openMobileSidebar);
    document.getElementById('sidebar-close-btn').addEventListener('click', closeMobileSidebar);
    document.getElementById('sidebar-backdrop').addEventListener('click', closeMobileSidebar);

    // Modal close handlers + Escape key
    document.querySelectorAll('[data-close-modal]').forEach(function (el) {
      el.addEventListener('click', function () {
        closeModal(el.getAttribute('data-close-modal'));
      });
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        ['modal-plant-profile', 'modal-edit-plant', 'modal-check-soil', 'modal-confirm'].forEach(closeModal);
        closeMobileSidebar();
      }
    });

    document.getElementById('confirm-modal-ok-btn').addEventListener('click', function () {
      const fn = activeConfirmHandler;
      activeConfirmHandler = null;
      closeModal('modal-confirm');
      if (typeof fn === 'function') fn();
    });

    // Seasonal adjustment selectors (sidebar & schedule synced)
    function onSeasonChange(newSeason) {
      if (!DATA.SEASON_CONFIG[newSeason]) return;
      appState.season = newSeason;
      persistState();
      renderAll();
      showToast('Seasonal mode set to ' + DATA.SEASON_CONFIG[newSeason].label + '.');
    }

    document.getElementById('sidebar-season-select').addEventListener('change', function (e) {
      onSeasonChange(e.target.value);
    });
    document.getElementById('schedule-season-select').addEventListener('change', function (e) {
      onSeasonChange(e.target.value);
    });

    // Reset Demo Data
    document.getElementById('reset-demo-btn').addEventListener('click', function () {
      openConfirmModal(
        'Reset Demo Data',
        'Replace your current plants and stored photos with the 4 sample LeafLogic demo plants?',
        async function () {
          await PhotoStorageService.clearAll();
          appState = createDemoData();
          expandedHistoryIds.clear();
          persistState();
          renderAll();
          showToast('Demo data restored.');
        }
      );
    });

    // Preset auto-fill
    document.getElementById('plant-preset').addEventListener('change', function (e) {
      const preset = DATA.PLANT_PRESETS.find(function (p) { return p.id === e.target.value; });
      if (!preset) return;
      document.getElementById('plant-name').value = preset.name;
      document.getElementById('plant-category').value = preset.category;
      document.getElementById('plant-sunlight').value = preset.sunlight;
      document.getElementById('plant-frequency').value = preset.wateringIntervalDays;
      if (!document.getElementById('plant-location').value.trim()) {
        document.getElementById('plant-location').value = preset.defaultLocation;
      }
      if (!document.getElementById('plant-notes').value.trim()) {
        document.getElementById('plant-notes').value = preset.notes;
      }
    });

    // File upload previews + Replace/Cancel controls
    bindFilePreview('addPlant', 'plant-photo-input', 'add-photo-preview-wrap', 'add-photo-preview', 'add-photo-filename', 'err-plant-photo');
    bindFilePreview('editPlant', 'edit-photo-input', 'edit-photo-preview-wrap', 'edit-photo-preview', 'edit-photo-filename', 'err-edit-photo');
    bindFilePreview('healthCheck', 'hc-photo-input', 'hc-photo-preview-wrap', 'hc-photo-preview', 'hc-photo-filename', 'err-hc-photo');
    bindFilePreview('journal', 'journal-photo-input', 'journal-photo-preview-wrap', 'journal-photo-preview', 'journal-photo-filename', 'err-journal-photo');

    document.getElementById('add-photo-replace-btn').addEventListener('click', function () {
      document.getElementById('plant-photo-input').click();
    });
    document.getElementById('add-photo-cancel-btn').addEventListener('click', clearAddPhotoSelection);

    document.getElementById('edit-photo-cancel-btn').addEventListener('click', clearEditPhotoSelection);

    document.getElementById('hc-photo-replace-btn').addEventListener('click', function () {
      document.getElementById('hc-photo-input').click();
    });
    document.getElementById('hc-photo-cancel-btn').addEventListener('click', clearHcPhotoSelection);

    document.getElementById('journal-photo-replace-btn').addEventListener('click', function () {
      document.getElementById('journal-photo-input').click();
    });
    document.getElementById('journal-photo-cancel-btn').addEventListener('click', clearJournalPhotoSelection);

    // Add New Plant submit
    document.getElementById('add-plant-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      clearFormErrors([
        'err-plant-name',
        'err-plant-location',
        'err-plant-category',
        'err-plant-sunlight',
        'err-plant-frequency',
        'err-plant-last-watered'
      ]);

      const payload = {
        name: document.getElementById('plant-name').value.trim(),
        location: document.getElementById('plant-location').value.trim(),
        category: document.getElementById('plant-category').value,
        sunlight: document.getElementById('plant-sunlight').value,
        wateringFrequencyDays: document.getElementById('plant-frequency').value,
        lastWateredDate: document.getElementById('plant-last-watered').value,
        notes: document.getElementById('plant-notes').value.trim()
      };

      const errors = validatePlantFields(payload);
      if (Object.keys(errors).length > 0) {
        if (errors.name) document.getElementById('err-plant-name').textContent = errors.name;
        if (errors.location) document.getElementById('err-plant-location').textContent = errors.location;
        if (errors.category) document.getElementById('err-plant-category').textContent = errors.category;
        if (errors.sunlight) document.getElementById('err-plant-sunlight').textContent = errors.sunlight;
        if (errors.frequency) document.getElementById('err-plant-frequency').textContent = errors.frequency;
        if (errors.lastWatered) document.getElementById('err-plant-last-watered').textContent = errors.lastWatered;
        return;
      }

      const today = DateUtils.todayKey();
      const newPlant = {
        id: generateId('plant'),
        name: payload.name,
        location: payload.location,
        category: payload.category,
        sunlight: payload.sunlight,
        wateringFrequencyDays: Number(payload.wateringFrequencyDays),
        lastWateredDate: payload.lastWateredDate,
        postponedUntilDate: null,
        postponeReason: '',
        notes: payload.notes,
        createdAt: today,
        history: [
          {
            id: generateId('hist'),
            date: today,
            type: 'added',
            title: 'Plant added',
            detail: 'Added ' + payload.name + ' in ' + payload.location + ' (every ' + payload.wateringFrequencyDays + ' days).'
          }
        ]
      };

      if (pendingUploads.addPlant && pendingUploads.addPlant.file) {
        const savedPhoto = await saveNewPhotoRecord(
          newPlant.id,
          pendingUploads.addPlant.file,
          'Initial plant photograph',
          [],
          'add-plant'
        );
        if (savedPhoto) {
          addPlantHistoryEntry(newPlant, {
            date: today,
            type: 'photo',
            title: 'Photograph uploaded',
            detail: 'Added initial photograph (' + savedPhoto.filename + ').',
            photoId: savedPhoto.id
          });
        }
      }

      appState.plants.unshift(newPlant);
      persistState();

      document.getElementById('add-plant-form').reset();
      document.getElementById('plant-last-watered').value = today;
      clearAddPhotoSelection();

      showToast('Added "' + newPlant.name + '" to My Plants.');
      navigateTo('my-plants');
    });

    document.getElementById('add-plant-reset-btn').addEventListener('click', function () {
      document.getElementById('add-plant-form').reset();
      document.getElementById('plant-last-watered').value = DateUtils.todayKey();
      clearAddPhotoSelection();
      clearFormErrors([
        'err-plant-name',
        'err-plant-location',
        'err-plant-category',
        'err-plant-sunlight',
        'err-plant-frequency',
        'err-plant-last-watered',
        'err-plant-photo'
      ]);
    });

    // Edit Plant submit
    document.getElementById('edit-plant-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      clearFormErrors(['err-edit-name', 'err-edit-location', 'err-edit-category', 'err-edit-frequency', 'err-edit-last-watered']);

      const plantId = document.getElementById('edit-plant-id').value;
      const plant = findPlant(plantId);
      if (!plant) return;

      const payload = {
        name: document.getElementById('edit-plant-name').value.trim(),
        location: document.getElementById('edit-plant-location').value.trim(),
        category: document.getElementById('edit-plant-category').value,
        sunlight: document.getElementById('edit-plant-sunlight').value,
        wateringFrequencyDays: document.getElementById('edit-plant-frequency').value,
        lastWateredDate: document.getElementById('edit-plant-last-watered').value,
        notes: document.getElementById('edit-plant-notes').value.trim()
      };

      const errors = validatePlantFields(payload);
      if (Object.keys(errors).length > 0) {
        if (errors.name) document.getElementById('err-edit-name').textContent = errors.name;
        if (errors.location) document.getElementById('err-edit-location').textContent = errors.location;
        if (errors.category) document.getElementById('err-edit-category').textContent = errors.category;
        if (errors.frequency) document.getElementById('err-edit-frequency').textContent = errors.frequency;
        if (errors.lastWatered) document.getElementById('err-edit-last-watered').textContent = errors.lastWatered;
        return;
      }

      plant.name = payload.name;
      plant.location = payload.location;
      plant.category = payload.category;
      plant.sunlight = payload.sunlight;
      plant.wateringFrequencyDays = Number(payload.wateringFrequencyDays);
      if (plant.lastWateredDate !== payload.lastWateredDate) {
        plant.lastWateredDate = payload.lastWateredDate;
        plant.postponedUntilDate = null;
        plant.postponeReason = '';
      }
      plant.notes = payload.notes;

      if (pendingUploads.editPlant && pendingUploads.editPlant.file) {
        const savedPhoto = await saveNewPhotoRecord(
          plant.id,
          pendingUploads.editPlant.file,
          'Updated plant photograph',
          [],
          'edit-plant'
        );
        if (savedPhoto) {
          addPlantHistoryEntry(plant, {
            date: DateUtils.todayKey(),
            type: 'photo',
            title: 'Photograph updated',
            detail: 'Uploaded new photograph (' + savedPhoto.filename + ').',
            photoId: savedPhoto.id
          });
        }
      }

      persistState();
      clearEditPhotoSelection();
      closeModal('modal-edit-plant');
      renderAll();
      showToast('Updated "' + plant.name + '".');
    });

    // My Plants search & filters
    ['filter-search', 'filter-location', 'filter-watering', 'filter-sunlight', 'filter-health'].forEach(function (id) {
      const el = document.getElementById(id);
      const evt = el.tagName === 'INPUT' ? 'input' : 'change';
      el.addEventListener(evt, renderMyPlants);
    });

    document.getElementById('clear-filters-btn').addEventListener('click', function () {
      document.getElementById('filter-search').value = '';
      document.getElementById('filter-location').value = 'all';
      document.getElementById('filter-watering').value = 'all';
      document.getElementById('filter-sunlight').value = 'all';
      document.getElementById('filter-health').value = 'all';
      renderMyPlants();
    });

    // Plant Health Check
    document.getElementById('hc-plant-select').addEventListener('change', function () {
      clearHcPhotoSelection();
      renderHealthCheckContext();
    });

    document.getElementById('hc-reset-btn').addEventListener('click', function () {
      document.getElementById('health-check-form').reset();
      document.querySelectorAll('#hc-symptoms-grid .symptom-option').forEach(function (lbl) {
        lbl.classList.remove('is-checked');
      });
      clearHcPhotoSelection();
      renderHealthCheckContext();
      clearFormErrors(['err-hc-plant', 'err-hc-symptoms', 'err-hc-photo']);
      document.getElementById('hc-results-empty').hidden = false;
      document.getElementById('hc-results-content').hidden = true;
    });

    document.getElementById('health-check-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      clearFormErrors(['err-hc-plant', 'err-hc-symptoms']);

      const plantId = document.getElementById('hc-plant-select').value;
      const plant = findPlant(plantId);
      const checkedBoxes = Array.from(document.querySelectorAll('input[name="hc-symptom"]:checked'));
      const selectedIds = checkedBoxes.map(function (cb) { return cb.value; });
      const observation = document.getElementById('hc-observations').value.trim();

      if (!plant) {
        document.getElementById('err-hc-plant').textContent = 'Please select an existing plant.';
        return;
      }
      if (selectedIds.length === 0) {
        document.getElementById('err-hc-symptoms').textContent = 'Please select at least one symptom to analyse.';
        return;
      }

      const selectedLabels = selectedIds.map(function (id) {
        const s = DATA.SYMPTOM_CATALOG.find(function (x) { return x.id === id; });
        return s ? s.label : id;
      });

      // Handle optional photograph cleanly via PhotoStorageService (not AI pixel analysis)
      let attachedPhotoId = null;
      if (pendingUploads.healthCheck) {
        if (pendingUploads.healthCheck.mode === 'new' && pendingUploads.healthCheck.file) {
          const savedPhoto = await saveNewPhotoRecord(
            plant.id,
            pendingUploads.healthCheck.file,
            observation || 'Health check snapshot',
            selectedLabels,
            'health-check'
          );
          if (savedPhoto) attachedPhotoId = savedPhoto.id;
        } else if (pendingUploads.healthCheck.mode === 'existing' && pendingUploads.healthCheck.photoId) {
          attachedPhotoId = pendingUploads.healthCheck.photoId;
        }
      }

      // Run offline rule-based symptom engine
      const analysis = SymptomRuleEngine.analyze(plant, selectedIds, appState.season);
      // Query future AI integration status (does not fake AI)
      const aiStatus = await ImageAnalysisIntegration.analyzeImageAsync(
        attachedPhotoId ? { id: attachedPhotoId } : null,
        { plantId: plant.id }
      );

      const today = DateUtils.todayKey();
      const topCauses = analysis.causes.slice(0, 3).map(function (c) {
        return c.title + ' (' + c.likelihood + ')';
      });

      addPlantHistoryEntry(plant, {
        date: today,
        type: 'health_check',
        title: 'Plant Health Check',
        detail: analysis.wateringContextSummary,
        symptoms: selectedLabels,
        causes: topCauses,
        observation: observation,
        photoId: attachedPhotoId
      });

      persistState();
      renderSidebarMeta();
      renderHealthCheckContext();

      // Render structured results
      const emptyEl = document.getElementById('hc-results-empty');
      const contentEl = document.getElementById('hc-results-content');
      emptyEl.hidden = true;
      contentEl.hidden = false;

      contentEl.innerHTML =
        '<div class="panel-header">' +
        '<div>' +
        '<h3 class="panel-title">Possible Causes for ' + escapeHtml(plant.name) + '</h3>' +
        '<p class="panel-subtitle">' + escapeHtml(analysis.wateringContextSummary) + '</p>' +
        '</div>' +
        '<span class="badge badge-neutral">Rule-Based Offline</span>' +
        '</div>' +
        '<p class="field-hint" style="margin-bottom:0.85rem"><strong>Selected symptoms:</strong> ' + escapeHtml(selectedLabels.join(', ')) + '</p>' +
        analysis.causes.map(function (cause, idx) {
          return (
            '<div class="cause-card">' +
            '<div class="cause-card-head">' +
            '<h4 class="cause-title">' + (idx + 1) + '. ' + escapeHtml(cause.title) + '</h4>' +
            '<span class="badge ' + cause.likelihoodBadge + '">' + escapeHtml(cause.likelihood) + ' likelihood</span>' +
            '</div>' +
            '<p class="cause-action">' + escapeHtml(cause.action) + '</p>' +
            (cause.historyReason ? '<p class="field-hint" style="margin-top:0.35rem"><strong>Watering history note:</strong> ' + escapeHtml(cause.historyReason) + '</p>' : '') +
            '</div>'
          );
        }).join('') +
        '<div class="soil-tip-banner" style="margin-top:0.85rem">' +
        '<strong>Physical Inspection Reminder:</strong> ' + escapeHtml(analysis.physicalInspectionReminder) +
        '</div>' +
        '<div class="diagnosis-disclaimer">' + escapeHtml(analysis.disclaimer) + '</div>' +
        '<p class="field-hint" style="margin-top:0.75rem">' +
        escapeHtml(aiStatus.message) + ' Saved to ' + escapeHtml(plant.name) + '\'s care history.' +
        '</p>';

      showToast('Health check saved to ' + plant.name + '\'s history.');
    });

    // Photo Journal upload & comparison listeners
    document.getElementById('journal-upload-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      clearFormErrors(['err-journal-plant', 'err-journal-photo']);

      const plantId = document.getElementById('journal-plant-select').value;
      const plant = findPlant(plantId);
      const observation = document.getElementById('journal-observations').value.trim();
      const symInput = document.getElementById('journal-symptoms-note').value.trim();

      if (!plant) {
        document.getElementById('err-journal-plant').textContent = 'Please choose a plant.';
        return;
      }
      if (!pendingUploads.journal || !pendingUploads.journal.file) {
        document.getElementById('err-journal-photo').textContent = 'Please select a JPG, PNG, or WEBP photograph.';
        return;
      }

      const symptomTags = symInput
        ? symInput.split(',').map(function (s) { return s.trim(); }).filter(Boolean)
        : [];

      const saved = await saveNewPhotoRecord(
        plant.id,
        pendingUploads.journal.file,
        observation,
        symptomTags,
        'journal'
      );

      if (saved) {
        addPlantHistoryEntry(plant, {
          date: saved.date,
          type: 'photo',
          title: 'Journal photograph added',
          detail: observation || 'Uploaded photograph (' + saved.filename + ').',
          symptoms: symptomTags,
          observation: observation,
          photoId: saved.id
        });
        persistState();
        document.getElementById('journal-upload-form').reset();
        clearJournalPhotoSelection();
        renderAll();
        showToast('Saved photograph to ' + plant.name + '\'s Photo Journal.');
      }
    });

    document.getElementById('journal-filter-plant').addEventListener('change', renderPhotoJournal);
    document.getElementById('compare-plant-select').addEventListener('change', renderPhotoComparison);
    document.getElementById('compare-photo-old').addEventListener('change', renderCompareStage);
    document.getElementById('compare-photo-new').addEventListener('change', renderCompareStage);

    // Plant History controls
    document.getElementById('history-plant-filter').addEventListener('change', renderPlantHistory);
    document.getElementById('history-order-select').addEventListener('change', renderPlantHistory);

    document.getElementById('history-expand-all-btn').addEventListener('click', function () {
      appState.plants.forEach(function (p) { expandedHistoryIds.add(p.id); });
      renderPlantHistory();
    });

    document.getElementById('history-collapse-all-btn').addEventListener('click', function () {
      expandedHistoryIds.clear();
      renderPlantHistory();
    });
  }

  async function bootstrap() {
    populateStaticDropdowns();
    renderSymptomCheckboxes();
    setupEventListeners();

    await PhotoStorageService.init();

    const loaded = StateStorage.load();
    if (loaded) {
      appState = loaded;
    } else {
      appState = createDemoData();
      persistState();
      if (StateStorage.lastError) {
        showStorageWarning(StateStorage.lastError);
      }
    }

    renderAll();
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();

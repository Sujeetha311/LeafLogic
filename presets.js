/**
 * LeafLogic – Plant Presets, Seasonal Rules & Offline Symptom Knowledge Base
 * Pure static configuration data; no external dependencies or API calls.
 */

window.LeafLogicData = (function () {
  'use strict';

  /**
   * 12 curated plant presets for quick addition.
   * Users can edit any auto-filled field before or after saving.
   */
  const PLANT_PRESETS = [
    {
      id: 'tulsi',
      name: 'Tulsi',
      category: 'Herb',
      sunlight: 'Bright',
      wateringIntervalDays: 2,
      defaultLocation: 'Balcony',
      notes: 'Holy Basil thrives in warm morning sunlight and prefers evenly moist, well-draining soil.'
    },
    {
      id: 'money-plant',
      name: 'Money Plant',
      category: 'Vine',
      sunlight: 'Medium',
      wateringIntervalDays: 5,
      defaultLocation: 'Living Room',
      notes: 'Allow the top inch of soil to dry slightly between waterings. Tolerates indirect indoor light well.'
    },
    {
      id: 'aloe-vera',
      name: 'Aloe Vera',
      category: 'Succulent',
      sunlight: 'Bright',
      wateringIntervalDays: 12,
      defaultLocation: 'Sunny Window',
      notes: 'Desert succulent. Water deeply but infrequently; ensure the pot has drainage holes to prevent root rot.'
    },
    {
      id: 'curry-leaf',
      name: 'Curry Leaf',
      category: 'Herb',
      sunlight: 'Bright',
      wateringIntervalDays: 3,
      defaultLocation: 'Patio / Terrace',
      notes: 'Loves bright sun and warm weather. Reduce watering during cooler winter months.'
    },
    {
      id: 'snake-plant',
      name: 'Snake Plant',
      category: 'Succulent',
      sunlight: 'Low',
      wateringIntervalDays: 14,
      defaultLocation: 'Bedroom',
      notes: 'Very resilient low-light plant. Overwatering is the most common issue; let soil dry almost completely.'
    },
    {
      id: 'pothos',
      name: 'Pothos',
      category: 'Vine',
      sunlight: 'Medium',
      wateringIntervalDays: 6,
      defaultLocation: 'Study Desk',
      notes: 'Easy-care trailing plant. Leaves droop slightly when thirsty and perk back up after watering.'
    },
    {
      id: 'peace-lily',
      name: 'Peace Lily',
      category: 'Flowering',
      sunlight: 'Low',
      wateringIntervalDays: 4,
      defaultLocation: 'Living Room',
      notes: 'Prefers consistently slightly moist soil and indirect light. Sensitive to chlorine and excess direct sun.'
    },
    {
      id: 'jade-plant',
      name: 'Jade Plant',
      category: 'Succulent',
      sunlight: 'Bright',
      wateringIntervalDays: 10,
      defaultLocation: 'Window Sill',
      notes: 'Stores water in thick leaves. Water only when top 2 inches of soil feel completely dry.'
    },
    {
      id: 'rubber-plant',
      name: 'Rubber Plant',
      category: 'Indoor Tree',
      sunlight: 'Bright',
      wateringIntervalDays: 7,
      defaultLocation: 'Living Room Corner',
      notes: 'Wipe glossy leaves occasionally to remove dust. Prefers bright, filtered light.'
    },
    {
      id: 'spider-plant',
      name: 'Spider Plant',
      category: 'Foliage',
      sunlight: 'Medium',
      wateringIntervalDays: 5,
      defaultLocation: 'Kitchen Window',
      notes: 'Fast-growing and pet-friendly. Brown leaf tips can appear from dry air or mineral buildup in tap water.'
    },
    {
      id: 'monstera',
      name: 'Monstera',
      category: 'Foliage',
      sunlight: 'Medium',
      wateringIntervalDays: 7,
      defaultLocation: 'Living Room',
      notes: 'Tropical climber that enjoys bright indirect light, chunky potting mix, and moderate humidity.'
    },
    {
      id: 'areca-palm',
      name: 'Areca Palm',
      category: 'Palm',
      sunlight: 'Bright',
      wateringIntervalDays: 4,
      defaultLocation: 'Sunroom',
      notes: 'Enjoys bright filtered light and light misting. Keep soil lightly moist, never waterlogged.'
    }
  ];

  const PLANT_CATEGORIES = [
    'Herb',
    'Foliage',
    'Vine',
    'Succulent',
    'Flowering',
    'Palm',
    'Indoor Tree',
    'Fern',
    'Other'
  ];

  const SUNLIGHT_LEVELS = ['Low', 'Medium', 'Bright'];

  /**
   * Approximate seasonal adjustments applied to base watering intervals.
   * These are starting recommendations, not live weather-based predictions.
   */
  const SEASON_CONFIG = {
    standard: {
      id: 'standard',
      label: 'Standard / Spring',
      multiplier: 1.0,
      description: 'Base watering schedule with no seasonal interval adjustment.'
    },
    summer: {
      id: 'summer',
      label: 'Peak Summer',
      multiplier: 0.8,
      description: 'Peak summer: interval decreased by 20% due to faster evaporation.'
    },
    monsoon: {
      id: 'monsoon',
      label: 'Monsoon',
      multiplier: 1.3,
      description: 'Monsoon: interval increased by 30% due to higher ambient humidity.'
    },
    winter: {
      id: 'winter',
      label: 'Winter',
      multiplier: 1.3,
      description: 'Winter: interval increased by 30% as plant growth and evaporation slow down.'
    }
  };

  /**
   * Symptom options and offline rule-based cause mappings.
   * Each symptom links to candidate causes with base weights and actionable guidance.
   */
  const SYMPTOM_CATALOG = [
    {
      id: 'yellow-lower-leaves',
      label: 'Yellow lower leaves',
      description: 'Older leaves near the base turning yellow or soft.',
      causes: [
        {
          id: 'overwatering',
          title: 'Possible overwatering',
          baseWeight: 42,
          action: 'Pause watering and check if the soil below the surface feels soggy or smells sour. Ensure drainage holes are clear.'
        },
        {
          id: 'natural-ageing',
          title: 'Possible natural ageing',
          baseWeight: 28,
          action: 'If only one or two oldest bottom leaves are yellowing while new growth looks healthy, gently prune them off.'
        },
        {
          id: 'drainage-moisture',
          title: 'Check drainage and soil moisture',
          baseWeight: 32,
          action: 'Inspect the saucer for standing water and verify the potting mix is not compacted around the roots.'
        }
      ]
    },
    {
      id: 'brown-crispy-tips',
      label: 'Brown crispy leaf tips',
      description: 'Dry, brittle brown edges or tips on leaves.',
      causes: [
        {
          id: 'low-humidity',
          title: 'Possible low humidity',
          baseWeight: 40,
          action: 'Move the plant away from AC vents or heaters and consider grouping plants together or using a pebble tray.'
        },
        {
          id: 'inconsistent-watering',
          title: 'Possible inconsistent watering',
          baseWeight: 38,
          action: 'Check soil moisture regularly so the root ball does not swing between bone-dry and soaked.'
        },
        {
          id: 'excess-fertiliser',
          title: 'Possible excess fertiliser',
          baseWeight: 26,
          action: 'Flush the soil thoroughly with plain water next time watering is due to wash away accumulated mineral salts.'
        }
      ]
    },
    {
      id: 'drooping-leaves',
      label: 'Drooping leaves',
      description: 'Leaves or stems wilting, curling downward, or losing firmness.',
      causes: [
        {
          id: 'underwatering',
          title: 'Possible underwatering',
          baseWeight: 40,
          action: 'Feel the top 1–2 inches of soil. If completely dry and pulling away from the pot edges, water deeply until it drains.'
        },
        {
          id: 'overwatering',
          title: 'Possible overwatering',
          baseWeight: 34,
          action: 'Wilting with wet soil can signal root stress. Do not add water; inspect roots for mushy dark sections.'
        },
        {
          id: 'heat-stress',
          title: 'Possible heat stress',
          baseWeight: 26,
          action: 'Shield the plant from harsh midday sun or hot drafts and observe whether leaves perk up in the evening.'
        }
      ]
    },
    {
      id: 'leaf-spots',
      label: 'Leaf spots',
      description: 'Dark, yellow-ringed, or water-soaked spots on foliage.',
      causes: [
        {
          id: 'fungal-problems',
          title: 'Possible fungal problems',
          baseWeight: 40,
          action: 'Avoid wetting foliage when watering, improve air circulation, and trim heavily spotted leaves with clean scissors.'
        },
        {
          id: 'bacterial-problems',
          title: 'Possible bacterial problems',
          baseWeight: 30,
          action: 'Isolate the plant from nearby plants, avoid misting, and remove affected leaves promptly.'
        },
        {
          id: 'pest-damage',
          title: 'Possible pest damage',
          baseWeight: 28,
          action: 'Inspect the undersides of leaves closely with good light for tiny mites, thrips, or stippling.'
        }
      ]
    },
    {
      id: 'leggy-growth',
      label: 'Leggy growth',
      description: 'Long, stretched stems with wide gaps between leaves.',
      causes: [
        {
          id: 'insufficient-sunlight',
          title: 'Possible insufficient sunlight',
          baseWeight: 52,
          action: 'Gradually relocate the plant closer to a brighter window and rotate the pot weekly for even growth.'
        },
        {
          id: 'growth-factors',
          title: 'Possible growth-related factors',
          baseWeight: 24,
          action: 'Prune overly stretched stems above a leaf node to encourage fuller branching during active growth.'
        }
      ]
    },
    {
      id: 'white-cottony-patches',
      label: 'White cottony patches',
      description: 'Fuzzy white clusters on stems, leaf joints, or undersides.',
      causes: [
        {
          id: 'mealybugs',
          title: 'Possible mealybugs',
          baseWeight: 54,
          action: 'Isolate the plant immediately. Dab visible cottony clusters with a cotton swab dipped in diluted rubbing alcohol or mild soapy water.'
        },
        {
          id: 'residue-mould',
          title: 'Possible residue or mould',
          baseWeight: 28,
          action: 'Gently wipe leaves with a damp cloth, improve airflow, and check if white fuzz appears on damp soil surface.'
        }
      ]
    }
  ];

  return {
    PLANT_PRESETS: PLANT_PRESETS,
    PLANT_CATEGORIES: PLANT_CATEGORIES,
    SUNLIGHT_LEVELS: SUNLIGHT_LEVELS,
    SEASON_CONFIG: SEASON_CONFIG,
    SYMPTOM_CATALOG: SYMPTOM_CATALOG
  };
})();

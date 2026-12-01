# LeafLogic – Smart Plant Care & Monitoring System

**Tagline:** *Grow Better. Care Smarter.*

LeafLogic is an offline-first, zero-dependency web application built with HTML5, CSS3, and vanilla JavaScript. It helps plant owners track their plants, follow soil-aware watering schedules, log care histories, maintain a visual photograph journal, and run rule-based symptom checks completely in the browser without external servers, API keys, or subscriptions.

---

## Main Features

1. **Care Dashboard**
   - Displays total plants, healthy/on-schedule plants, plants requiring attention, overdue plants, and upcoming watering reminders.
   - Highlights **Needs Attention Today** (overdue plants listed first, followed by plants due today).
   - Shows recently added plants, recently uploaded photographs, and quick navigation buttons.

2. **Add New Plant & Presets**
   - Supports 12 curated presets (*Tulsi, Money Plant, Aloe Vera, Curry Leaf, Snake Plant, Pothos, Peace Lily, Jade Plant, Rubber Plant, Spider Plant, Monstera, Areca Palm*) that auto-fill suggested sunlight and watering intervals while keeping every field editable.
   - Validates inputs and assigns each plant a unique ID.

3. **My Plants & Search/Filtering**
   - Individual plant cards with photos (or default SVG illustrations), watering dates, status badges, and watering-based health scores (`0–100`: *Happy plant*, *Thirsty plant*, *Needs attention*).
   - Search by plant name and filter by location, watering status, sunlight requirement, and health status.
   - Complete Plant Profile view with details, photographs, care history, symptoms, and watering records.

4. **Smart Watering Reminder System**
   - Uses local midnight-normalized date calculations to avoid time-zone drift.
   - Statuses: `OVERDUE` (Red), `WATER TODAY` (Orange), and `UPCOMING` (Green).
   - Care actions:
     - **Mark as Watered**: Updates last watered date to today and logs the event.
     - **Check Soil**: Prompts *"Is the top inch of soil dry?"* — if No, postpones the next watering check by 2 days and logs the decision.
     - **Skip (Rain/Humid)**: Postpones the next watering check by 1 day and records the reason.
   - **Seasonal Adjustments**: Winter (`+30%`), Monsoon (`+30%`), Peak Summer (`-20%`), clearly noted as approximate starting recommendations rather than live weather predictions.

5. **Plant Photo Upload & Photo Journal**
   - Supports `JPG`, `JPEG`, `PNG`, and `WEBP` up to 5 MB with live preview, replace, and cancel controls.
   - Associates every photograph with its plant and displays a chronological **Photo Journal** with observations, reported symptoms, and a **Side-by-Side Comparison** tool.

6. **Offline Plant Health Check (Rule-Based Symptom Checker)**
   - Evaluates selected symptoms (*Yellow lower leaves, Brown crispy leaf tips, Drooping leaves, Leaf spots, Leggy growth, White cottony patches*) combined with the plant's watering history (e.g., 3+ waterings within 7 days increases overwatering likelihood).
   - Outputs ranked possible causes (`Higher`, `Moderate`, `Lower` likelihood), suggested actions, and a physical inspection reminder.

7. **Plant History & Demo Data**
   - Expandable chronological timelines per plant recording addition date, waterings, soil checks, skipped days, photos, symptoms, and observations.
   - Includes 4 demo plants on first launch and a **Reset Demo Data** button.

---

## Technologies Used

- **HTML5** (semantic layout, accessible modals, forms, inline SVG icons)
- **CSS3** (CSS Grid, Flexbox, custom properties, `@media (prefers-color-scheme: dark)` light/dark themes, responsive down to 360px)
- **Vanilla JavaScript** (zero frameworks, zero build tools, zero external CDNs)
- **Browser Storage APIs**: `localStorage` and `IndexedDB`

---

## File Structure

```text
leaflogic/
├── index.html   # Application layout, navigation sections, forms, and modals
├── style.css    # Responsive light/dark theme styling and animations
├── presets.js   # 12 plant presets, categories, seasonal multipliers, and symptom rules
├── app.js       # Date math, localStorage/IndexedDB layers, engines, and UI controllers
└── README.md    # Documentation
```

---

## How to Run the Website

No installation, server, or build step is required:

1. Download or locate the `leaflogic` project folder.
2. Double-click **`index.html`** (or open it directly in any modern browser such as Chrome, Edge, Firefox, or Safari).
3. The application runs immediately and works completely offline.

---

## How Local Data Storage Works

- **`localStorage` (`leaflogic_app_state_v1`)**: Stores registered plant records, seasonal mode selection, care history timelines, health check results, and photograph metadata. Wrapped in `try/catch` blocks to handle quota or restricted-storage errors gracefully.
- **`IndexedDB` (`LeafLogicPhotoDB`)**: Stores uploaded photograph binary `Blob`s locally in the browser and binds them to plant IDs using object URLs. No data or photographs ever leave your device.

---

## Known Limitations

- **Browser-bound data**: Because all records and photos live in your browser's `localStorage` and `IndexedDB`, clearing browser site data removes saved plants and photos, and data does not sync automatically across different devices or browsers.
- **No push notifications**: Watering reminders appear inside the web dashboard when opened rather than sending background OS/mobile push alerts.
- **Approximate indicators**: Health scores (`0–100`) and seasonal adjustments (`-20%` / `+30%`) are rule-of-thumb indicators based on schedule adherence and history, not scientific measurements or live weather feeds.
- **Offline symptom engine**: Symptom analysis relies strictly on user-selected symptoms and watering history; uploaded photographs are not automatically analyzed in this offline version.

---

## Future AI Integration Possibilities

`app.js` isolates photo storage (`PhotoStorageService`), rule-based symptom reasoning (`SymptomRuleEngine`), and the future vision hook (`ImageAnalysisIntegration`). This clean separation makes it straightforward to later connect:
- An on-device TensorFlow.js / WebGPU leaf-condition classifier that remains privacy-preserving and offline.
- An optional user-configured vision API for photo-assisted pest or fungal spot detection while keeping the offline symptom checker as a reliable fallback.

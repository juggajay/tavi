// The data credits the apps show, as the licences ask. FSANZ's data user licence asks for the work to be attributed
// to FSANZ, for the title and the licence's address, for changes to be marked, for its limitation of data statement and
// that the data is Australian; it gives no endorsement. Its licence page names the Australian Food Composition Database;
// AUSNUT 2023 is treated the same way (its own licence was not confirmed). Open Food Facts is under the Open Database
// Licence. No imports, so the apps can show the same words.
export const FSANZ_LICENCE = "https://www.foodstandards.gov.au/science-data/monitoringnutrients/afcd/datauserlicenceagreement";
export const OFF_LICENCE = "https://opendatacommons.org/licenses/odbl/1-0/";
export const CREDITS = {
  fsanz: {
    short: "Based on Australian food composition data, FSANZ",
    words: "Based on Australian food composition data, FSANZ: the Australian Food Composition Database (AFCD) Release 3 and AUSNUT 2023, © Food Standards Australia New Zealand, used under FSANZ's data user licence. "
      + "Converted on this PC for searching: the figures per 100 g are as published, and portions are worked out by this app from FSANZ's measures or its own household table. "
      + "This app is not endorsed by FSANZ. There are limitations associated with food composition databases: food composition data may represent an average of the nutrient content of a particular sample of foods and ingredients, "
      + "determined at a particular time, and the nutrient composition of foods can vary substantially between batches and brands. The data is Australian and may not be appropriate for use in other countries.",
    link: FSANZ_LICENCE,
  },
  off: {
    short: "Product data from Open Food Facts, ODbL",
    words: "Product data from Open Food Facts (openfoodfacts.org), made available under the Open Database Licence (ODbL). Products are looked up one barcode at a time and kept on this PC.",
    link: OFF_LICENCE,
  },
} as const;

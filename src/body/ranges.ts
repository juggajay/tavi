// The published ranges the checks say where he sits against, each with its source and year. Only these: each was
// checked at its source in December 2026. Where no sound range exists (the recovery measure for a recording this short,
// the face's tension, eye openness and left-right figures, the face pulse) the checks compare him only with his own
// earlier checks. The sentences are made from these in words.ts and measure-words.ts. No imports, so the phone and the
// PC share them.

/**
 * Resting pulse, adults: 60 to 100 a minute; lower can be normal in people who exercise a lot. healthdirect
 * (Australian Government), current guidance read December 2026:
 * https://www.healthdirect.gov.au/symptoms/resting-heart-rate
 */
export const RESTING_PULSE = { low: 60, high: 100, source: "healthdirect", year: 2026 } as const;

/**
 * Waist against height: 0.40 to 0.49 the guideline's range, 0.50 to 0.59 increased risk, 0.60 or more high risk.
 * NICE NG246, 2022 recommendations:
 * https://www.nice.org.uk/guidance/ng246/chapter/Identifying-and-assessing-overweight-obesity-and-central-adiposity
 * Said only with a waist from the tape or a body scan and a height the scan measured (the app has no other height).
 */
export const WAIST_HEIGHT = { low: 0.4, increased: 0.5, high: 0.6, source: "NICE NG246", year: 2022 } as const;

/**
 * Waist, Australian Government: men 94 cm increased risk and 102 greatly increased; women 80 and 88. Department of
 * Health, current guidance read December 2026: https://www.health.gov.au/topics/overweight-and-obesity/bmi-and-waist
 * Kept for when the app knows his sex; it never asks and does not know it today, so these are not said yet and the
 * waist is put against his height only.
 */
export const WAIST_AU = { men: { increased: 94, greatly: 102 }, women: { increased: 80, greatly: 88 }, source: "Australian Government Department of Health", year: 2026 } as const;

/**
 * Blinks a minute while quietly looking ahead: roughly 8 to 21 (the 95% range across studies); looking at a screen
 * lowers it. Doughty 2001, a review: https://pubmed.ncbi.nlm.nih.gov/11700965/
 */
export const RESTING_BLINKS = { low: 8, high: 21, source: "Doughty", year: 2001 } as const;

/**
 * The alertness test has no published range for a 3 minute phone test (Grant et al. 2017,
 * https://pubmed.ncbi.nlm.nih.gov/27325169/; Pahari et al. 2025, https://www.nature.com/articles/s41598-025-23155-z).
 * This is the app's own rough guide to its lapse count, as a share of the test's answers, and is said as that, never
 * as a medical cut-off: a rested 3 minute test of about 60 answers has a few lapses (up to about 3), and short sleep
 * brings on more.
 */
export const LAPSE_GUIDE = { few: 0.05, fair: 0.12 } as const;

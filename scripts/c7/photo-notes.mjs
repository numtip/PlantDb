/** Editorial notes on photographs, by legacy record id. No record values belong in this file. */
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

/** specimen plates, diagrams and captioned images: shown whole, never cropped */
export const WHOLE = new Set([...range(342, 367), 180, 201, 203, 204, 208, 332, 337]);

/** home page wall, arranged by eye: white, pink, violet, blue, green, yellow, orange, red */
export const WALL = [3, 18, 9, 7, 28, 23, 109, 16, 24, 22, 6, 11, 13, 10, 20, 164, 44, 108, 76, 336, 14, 371, 145, 19, 163, 8, 26, 162, 146, 156];

/** the photograph that stands for a category (default: its first record) */
export const CATEGORY_LEAD = { flower: 20, orchid: 24, 'fruit-varieties': 156, vegetable: 371, horticulture: 28, crops: 200, longan2: 359, wildlife: 176 };

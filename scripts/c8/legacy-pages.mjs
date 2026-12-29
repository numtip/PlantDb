/**
 * Legacy Joomla menu pages → new pages. Verified by comparing the records each legacy page lists with
 * the new category (2026-12-29), not by name: `curcuma1`, for example, is the desert rose page.
 */
const category = (slug, kind = 'plants') => `${kind}/category/${slug}/`;
export const MENU = {
  '': '', plant: 'plants/', wildlife: 'animals/', 'research-project': 'research/', 'research-plant': 'research/',
  'about-project': 'about/', smartsearch: 'search/', sitemap: '',
  horticulture: category('horticulture'), 'horticulture/flower': category('flower'), 'horticulture/fruits': category('fruit-varieties'), 'horticulture/vegetable': category('vegetable'),
  'horticulture/flower/orchid': category('orchid'), 'horticulture/flower/orchid/orchid-er': category('woman'), 'horticulture/flower/orchid/orchid-ele': category('elephant'),
  'horticulture/flower/curcuma': category('curcuma-siam-tulip'), 'horticulture/flower/curcuma1': category('azalea'), 'horticulture/flower/anthurium': category('anthurium'),
  crops: category('crops'), 'crops/rice': category('rice'), 'crops/bean': category('peanuts'), 'crops/sweet-corn': category('sweet-corn'),
  fish2: category('fish', 'animals'), pig: category('pig', 'animals'), insect2: category('insect', 'animals'),
  'list-all-categories/27-about-project': 'about/', 'list-all-categories/27-about-project/63-about-project': 'about/', 'list-all-categories/27-about-project/64-smart-search': 'search/',
  'list-all-categories/29-researchpb': 'research/', 'list-all-categories/29-researchpb/67-research-project': 'research/',
};
/** sample content of the Joomla template, never part of the collection: answered with "410 Gone" */
export const GONE = ['category-blog', 'list-all-categories', 'extension', 'component'];

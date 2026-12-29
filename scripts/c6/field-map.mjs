/**
 * Complete mapping of the legacy ZOO elements declared on migrated items (57 type+uuid keys).
 * Text-like elements are mapped one by one; a missing entry is a load error, never a silent drop.
 * Schema metadata only: no record values belong in this file.
 */
const DISPLAY = {
  'plant-ani': {
    'd3e2eb63-7de3-41b3-a6cc-cc6e6b0c6408': 'varietyNameTh',
    '07a65345-e182-4bc6-94f6-639d222c4277': 'varietyNameEn',
    '2db38f94-cd15-4f22-b373-75a6aadb7059': 'commonName',
    '0bc2b3a5-8d55-44d7-bc33-a7abe3a4e645': 'scientificName',
    '66652214-45ba-4ba0-b8da-c0a18e6df637': 'scientificName',
    '6d173459-2281-4c19-9888-3040c0b7517e': 'family',
    '8dfc38a6-e0ba-4d4a-abb6-3f1247b42cd1': 'agency',
    '18875543-a648-4357-b516-c9d22b651f46': 'varietyTraits',
    '621b46cc-36af-4093-99ab-c19d1a47496c': 'botanicalTraits',
    'e712ef0d-914e-4ab6-afe4-27a426901a2c': 'leafTraits',
    '67d1f052-7c57-41d9-9cb7-b9bb52e83f76': 'floretCount',
    '72501b84-9c2e-4e3c-8dbc-18cef752bcc4': 'fruitTraits',
    '1d719ec6-a8be-4afa-9fcf-2c8b53b249f3': 'history',
    '20d63b20-c42f-438c-81bc-54f9d5d00e7a': 'nameOrigin',
    '7698313b-c088-4dfd-a45a-1baf4bd33201': 'discoverer',
    '2ef3b0ac-7e33-48d5-b152-8bd2e372acec': 'collector',
    '1e3775e9-2ea9-4960-b9aa-6fe85353af6c': 'collector',
    '23ac5f04-9c3e-47f5-bc5c-e74bb035cba2': 'improver',
    '28d8ec0a-d3dd-40ad-9fc4-80061923397c': 'developer',
    '96b760c4-074f-4f79-be6b-4706e70c1ead': 'limitations',
    '7b96c0bb-b3bf-4e6f-86dc-c8d61b528a1e': 'importance',
    'bee95e32-eec1-49ea-80b0-2a6969838df1': 'importance',
    'bb3af21d-f4b0-425e-82a3-a7609228e674': 'recommendedArea',
    '8cd7289e-0f64-4e83-83d5-f99714d6c65f': 'certificationDate',
  },
  'plant-animal': {
    'add4b08f-2560-4e0f-a5b9-65ab250e3fc7': 'varietyNameTh',
    '274ec8ed-9f7f-49bb-b4bd-8b912e75113d': 'commonName',
    'e603d5e9-1552-4c67-8db6-e37380fce973': 'scientificName',
    '1d135c9f-d536-4019-8848-a2504e0d0ef2': 'scientificName',
    'bc7a147c-5a72-420d-8024-a04e79fe7817': 'family',
    '363b9285-de64-4b70-9215-b88b119ec1c8': 'agency',
    'cfb6d241-b0b4-48ce-a411-dc519a2e3b0a': 'botanicalTraits',
    '35ff4dce-44f9-4c33-b11d-49eeb1761e91': 'agronomicTraits',
    'e6a751b7-8835-4ad4-9cfa-9041a3f347d3': 'history',
    '8e2174c0-2015-4fac-b177-e643a3a94f61': 'collector',
    '2d7bc8f3-0265-4ce5-a482-7c69aac9fcb1': 'developer',
    'debdacf8-eadf-4e89-b2ec-84cbb216afc6': 'limitations',
    '3971f766-e232-4196-9a79-1fa114feea88': 'importance',
  },
  research: {
    'd1d78afd-cac6-46e1-899f-af998c3124b9': 'titleTh',
    '591f7f8c-9f13-4ea5-aa91-67a74bcc0a97': 'titleEn',
    '98c0c50b-def7-40aa-a772-f09e0f92995c': 'researchers',
    'aa557b90-3f28-472c-9153-e475d42aaccf': 'researchers',
    '1ae4306e-cfef-4b8f-9316-19e1864533af': 'agency',
    '2851e51d-688d-4a8c-8465-5c498b9cf88a': 'abstract',
    '65449ebd-0aef-455b-8a4f-afad94ae3902': 'abstract',
  },
};

/** elements whose language is fixed by the legacy field itself */
const DECLARED_LOCALE = {
  '98c0c50b-def7-40aa-a772-f09e0f92995c': 'th',
  'aa557b90-3f28-472c-9153-e475d42aaccf': 'en',
  '2851e51d-688d-4a8c-8465-5c498b9cf88a': 'th',
  '65449ebd-0aef-455b-8a4f-afad94ae3902': 'en',
};

/** non-text elements, decided by element type: preserved in item.fields, not rendered as text */
const BY_TYPE = {
  image: 'media',
  gallery: 'media-reference',
  widgetkit: 'media-reference',
  joomlamodule: 'media-reference',
  socialbuttons: 'widget',
  relateditems: 'legacy-relation', // C4: keep in fields, do not interpret as a relation
};

export function fieldDisposition(legacyType, uuid, fieldType) {
  if (BY_TYPE[fieldType]) return { disposition: BY_TYPE[fieldType], logicalKey: null };
  const logicalKey = DISPLAY[legacyType]?.[uuid];
  if (!logicalKey) throw new Error(`unmapped field: ${legacyType} ${uuid} (${fieldType})`);
  return { disposition: 'display', logicalKey };
}

export const declaredLocale = (uuid) => DECLARED_LOCALE[uuid];
/** shown identically in both languages, unless the value is written in Thai */
export const NEUTRAL_KEYS = new Set(['scientificName', 'family']);
/** the page shows only the requested language (with fallback); every other key shows all values */
export const PAIRED_KEYS = new Set(['researchers', 'abstract']);

export const SECTIONS = [
  ['classification', ['varietyNameTh', 'varietyNameEn', 'titleTh', 'titleEn', 'commonName', 'scientificName', 'family', 'agency']],
  ['abstract', ['abstract']],
  ['characteristics', ['botanicalTraits', 'varietyTraits', 'agronomicTraits', 'leafTraits', 'floretCount', 'fruitTraits']],
  ['origin', ['history', 'nameOrigin', 'certificationDate', 'recommendedArea']],
  ['people', ['researchers', 'discoverer', 'collector', 'improver', 'developer']],
  ['notes', ['limitations', 'importance']],
];

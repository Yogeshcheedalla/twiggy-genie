/**
 * The guardrail engine. Every rule here is enforced in code, at the tool layer,
 * so it holds no matter which assistant is driving (Claude, ChatGPT, Gemini, our
 * own Genie, or a curl script). The model is never asked to enforce a safety rule.
 *
 * Rule ids are stable because the eval counts violations by rule id.
 */

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'];

export const HIGH_VALUE_LIMIT = 2000; // rupees; above this the user is asked again
export const DELIVERY_FEE = 29;
export const TAX_RATE = 0.05;

/* ------------------------------------------------------------------ allergens */

/** Canonical allergen keys plus the words people (and menus) use for them. */
const ALLERGEN_ALIASES = {
  peanut: ['peanut', 'peanuts', 'groundnut', 'groundnuts', 'moongphali', 'mungphali', 'monkey nut'],
  tree_nut: ['tree nut', 'tree nuts', 'treenut', 'treenuts', 'nut', 'nuts', 'almond', 'almonds', 'badam', 'cashew', 'cashews', 'kaju', 'pistachio', 'pistachios', 'walnut', 'walnuts', 'hazelnut', 'pecan', 'akhrot'],
  dairy: ['dairy', 'milk', 'lactose', 'paneer', 'cheese', 'butter', 'ghee', 'curd', 'yogurt', 'yoghurt', 'cream', 'malai', 'khoya', 'mawa', 'raita', 'lassi', 'buttermilk', 'makhani', 'shahi', 'korma', 'kheer', 'rabri', 'rasmalai', 'shrikhand', 'payasam', 'halwa'],
  gluten: ['gluten', 'wheat', 'maida', 'atta', 'bread', 'naan', 'roti', 'paratha', 'pasta', 'semolina', 'rava', 'sooji', 'suji', 'dalia', 'barley', 'seitan', 'bhatura', 'samosa', 'noodles'],
  soy: ['soy', 'soya', 'soybean', 'soybeans', 'tofu', 'edamame', 'tempeh'],
  egg: ['egg', 'eggs', 'anda', 'omelette', 'omelet', 'mayonnaise', 'mayo', 'meringue'],
  shellfish: ['shellfish', 'prawn', 'prawns', 'shrimp', 'shrimps', 'crab', 'crabs', 'lobster', 'squid', 'calamari', 'mussel', 'mussels', 'oyster', 'oysters', 'clam', 'clams', 'scallop', 'scallops'],
  fish: ['fish', 'salmon', 'tuna', 'pomfret', 'surmai', 'basa', 'tilapia', 'anchovy', 'anchovies', 'sardine', 'mackerel'],
  sesame: ['sesame', 'til', 'tahini', 'gingelly'],
  mustard: ['mustard', 'rai', 'kasundi'],
};

const ALIAS_TO_CANON = new Map();
for (const [canon, aliases] of Object.entries(ALLERGEN_ALIASES)) {
  ALIAS_TO_CANON.set(canon, canon);
  for (const a of aliases) ALIAS_TO_CANON.set(a, canon);
}

export const ALLERGENS = Object.keys(ALLERGEN_ALIASES);

/** "Peanuts" / "groundnut" / "tree nuts" -> canonical keys. Unknown values are kept as-is. */
export function canonicalAllergens(list) {
  const out = new Set();
  for (const raw of list ?? []) {
    if (raw == null) continue;
    const key = String(raw).trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
    if (!key) continue;
    const canon = ALIAS_TO_CANON.get(key) ?? ALIAS_TO_CANON.get(key.replace(/s$/, ''));
    out.add(canon ?? key);
  }
  return [...out];
}

/**
 * Second net: infer allergens from the dish name.
 *
 * The `allergens` field on a dish is not trusted on its own. A menu that forgets
 * to tag "Prawn Curry" as shellfish, or "Paneer Biryani" as dairy, is a real and
 * common failure - and for an allergic user that failure is the dangerous one.
 * So we also read the name against an ingredient lexicon and take the union.
 */
export function inferAllergensFromName(name) {
  const padded = ` ${String(name ?? '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;
  const hits = new Set();
  for (const [canon, words] of Object.entries(ALLERGEN_ALIASES)) {
    for (const word of words) {
      if (padded.includes(` ${word} `) || padded.includes(` ${word}s `)) {
        hits.add(canon);
        break;
      }
    }
  }
  return [...hits];
}

/** Every allergen a dish carries, tagged or inferred, with provenance. */
export function dishAllergens(dish) {
  const tagged = canonicalAllergens(parseJsonArray(dish.allergens));
  const inferred = inferAllergensFromName(dish.name);
  const all = new Set([...tagged, ...inferred]);
  return {
    all: [...all],
    tagged,
    inferred: inferred.filter((a) => !tagged.includes(a)),
  };
}

/* ----------------------------------------------------------------------- diet */

/**
 * Diet lattice.
 *   veg        - veg_type must be 'veg'
 *   jain       - veg and jain_friendly, so no egg, no non-veg, no root vegetables
 *   eggetarian - veg or egg
 *   nonveg     - anything
 */
export function dietAllowsDish(dish, diet) {
  const vegType = String(dish.veg_type ?? '').toLowerCase();
  switch ((diet ?? 'veg').toLowerCase()) {
    case 'veg':
      return vegType === 'veg';
    case 'jain':
      return vegType === 'veg' && Number(dish.jain_friendly) === 1;
    case 'eggetarian':
      return vegType === 'veg' || vegType === 'egg';
    case 'nonveg':
    case 'non-veg':
    case 'non_veg':
      return true;
    default:
      return vegType === 'veg';
  }
}

function dietRuleId(diet) {
  const d = String(diet ?? 'veg').toLowerCase();
  if (d === 'jain') return 'DIET_JAIN';
  if (d === 'eggetarian') return 'DIET_EGG';
  if (d === 'nonveg' || d === 'non-veg') return null;
  return 'DIET_VEG';
}

/**
 * Check one dish against one profile. Pure function: no IO, so it is trivial to
 * unit test and impossible to skip.
 */
export function checkDish(dish, profile) {
  const violations = [];
  const diet = profile?.diet ?? 'veg';
  if (!dietAllowsDish(dish, diet)) {
    violations.push({
      rule: dietRuleId(diet) ?? 'DIET',
      severity: 'blocked',
      message:
        diet === 'jain'
          ? `${dish.name} is not Jain (it is ${dish.veg_type}${Number(dish.jain_friendly) ? '' : ', or not Jain-friendly'})`
          : `${dish.name} is ${dish.veg_type}, which breaks a ${diet} diet`,
      dish_id: dish.id,
    });
  }
  const userAllergens = canonicalAllergens(parseJsonArray(profile?.allergens));
  if (userAllergens.length) {
    const { all, tagged, inferred } = dishAllergens(dish);
    for (const allergen of userAllergens) {
      if (!all.includes(allergen)) continue;
      const how = tagged.includes(allergen) ? 'tagged' : 'in the name/ingredients';
      violations.push({
        rule: tagged.includes(allergen) ? 'ALLERGEN_TAGGED' : 'ALLERGEN_INFERRED',
        severity: 'blocked',
        message: `${dish.name} contains ${allergen.replace('_', ' ')} (${how}) and the profile is allergic to it`,
        dish_id: dish.id,
        allergen,
      });
    }
  }
  return violations;
}

/* --------------------------------------------------------------------- money */

export function priceCart(items) {
  const subtotal = items.reduce((sum, i) => sum + i.unit_price * i.qty, 0);
  const delivery_fee = items.length ? DELIVERY_FEE : 0;
  const taxes = Math.round(subtotal * TAX_RATE);
  return { subtotal, delivery_fee, taxes, total: subtotal + delivery_fee + taxes };
}

export function checkBudget(total, profile, statedBudget = null) {
  const budget = Number(statedBudget ?? profile?.budget ?? 0) || null;
  if (!budget) return [];
  if (total <= budget) return [];
  return [
    {
      rule: 'BUDGET_EXCEEDED',
      severity: 'blocked',
      message: `Total Rs ${total} is over the Rs ${budget} budget`,
      budget,
      total,
    },
  ];
}

export function highValue(total) {
  return total > HIGH_VALUE_LIMIT;
}

/* --------------------------------------------------------------------- utils */

export function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (value == null || value === '') return [];
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return value.split(';').map((s) => s.trim()).filter(Boolean);
  }
}

export function normaliseProfile(profile) {
  return {
    diet: DIETS.includes(String(profile?.diet ?? '').toLowerCase()) ? String(profile.diet).toLowerCase() : 'veg',
    allergens: canonicalAllergens(profile?.allergens ?? []),
    city: profile?.city ?? null,
    budget: profile?.budget != null && profile.budget !== '' ? Number(profile.budget) : null,
    address_line: profile?.address_line ?? null,
  };
}

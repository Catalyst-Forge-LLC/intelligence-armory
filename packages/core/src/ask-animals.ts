/**
 * Questions about a sick animal. A person's dose can kill a pet, so these never
 * use the medical books written for people, and never give an amount of medicine.
 */

const KINDS: ReadonlyArray<readonly [string, string]> = [
  ["dog", "dogs?|dogg(?:y|ies|o)|pupp(?:y|ies)|pups?|canines?"],
  ["cat", "cats?|kitt(?:y|ies|ens?)|felines?"],
  ["horse", "horses?|pon(?:y|ies)|foals?|mares?|equines?|donkeys?"],
  ["rabbit", "rabbits?|bunn(?:y|ies)"],
  ["rodent", "hamsters?|guinea pigs?|gerbils?|pet (?:rat|mouse|rats|mice)|chinchillas?"],
  ["ferret", "ferrets?"],
  ["bird", "parrots?|parakeets?|budgies?|cockatiels?|chickens?|hens?|roosters?|chicks?|ducks?|ducklings?|turkeys?|poultry|(?:pet|my|our) birds?"],
  ["goat", "goats?"],
  ["sheep", "sheep|lambs?|ewes?"],
  ["cow", "cows?|cattle|heifers?|bulls?|bovines?"],
  ["pig", "pigs?|piglets?|hogs?|sows?"],
  ["reptile", "tortoises?|turtles?|lizards?|geckos?|bearded dragons?|iguanas?|(?:pet|my|our) snakes?"],
  ["fish", "goldfish|(?:pet|my|our) fish|aquarium fish"],
  ["pet", "pets?|livestock|vets?|veterinar\\w*"],
];

const ANY = KINDS.map(([, words]) => words).join("|");
const THE = "(?:(?:a|an|the|my|our|his|her|their|your|some|stray|neighbou?r[’']?s)\\s+)*";
const PERSON = "(?:me|us|him|her|someone|people|a (?:man|woman|child|person|kid|baby|toddler)|(?:my|our|his|her|their|the) (?:\\w+ )?(?:son|daughter|child|children|kids?|baby|toddler|wife|husband|partner|mother|father|mum|mom|dad|friend|brother|sister|neighbou?r|hand|arm|leg|face|finger|foot|ankle))";

/** The animal is mentioned, but it is a person who is hurt or eating. */
const PERSON_HURT = [
  `\\b(?:bit|bitten|scratched|kicked|attacked|stung|mauled|licked|gored|trampled) by ${THE}(?:${ANY})\\b`,
  `\\b(?:${ANY})\\s+(?:just\\s+|has\\s+|had\\s+)?(?:bit|bitten|scratched|kicked|attacked|mauled|licked|knocked|gored|trampled)\\s+${PERSON}\\b`,
  `\\b(?:fell|fallen|thrown|falling) (?:off|from) ${THE}(?:${ANY})\\b`,
  `\\ballerg(?:ic|y|ies) (?:to|from) ${THE}(?:${ANY})\\b`,
  `\\b(?:raw|undercooked|cooked|roast|fried|grilled|leftover|frozen|spoiled|canned)\\s+(?:chicken|turkey|duck|lamb|fish)\\b`,
  "\\b(?:ate|eat|eating|eaten|cook|cooking)\\s+(?:some\\s+|bad\\s+|the\\s+|a\\s+)*(?:chicken|turkey|duck|lamb|goat|rabbit)\\b",
  "\\bhot dogs?\\b|\\bcat scratch (?:fever|disease)\\b|\\bchicken ?pox\\b|\\b(?:chicken|turkey) (?:soup|broth|breast|bones?)\\b|\\bcharley horse\\b|\\b(?:bird|swine) flu\\b|\\bguinea pig for\\b",
].map((source) => new RegExp(source, "gi"));

const BITE = new RegExp(`\\b(?:${ANY})[’']?s?\\s+(?:bites?|scratch(?:es)?|kicks?|allerg(?:y|ies)|dander|hair)\\b`, "gi");
const ANIMAL = new RegExp(`\\b(?:${ANY})\\b`, "i");

/** Someone is asking for themselves or another person. */
const FOR_PERSON = /\b(?:(?:can|should|could|may|do|did|must) (?:i|we) (?:safely )?(?:take|have|drink|swallow|use)|i(?:[’']ve| have| am|[’']m| feel| took| got| burn\w*| cut)|for (?:me|myself|adults?|humans?|people|a person|child(?:ren)?|kids?|a baby|toddlers?)|(?:my|our) (?:\w+ )?(?:son|daughter|child|children|kids?|baby|toddler|wife|husband|partner|mother|father|mum|mom|dad|friend|brother|sister|grand\w+)|(?:my|your) (?:own )?(?:hand|arm|leg|head|chest|back|stomach|throat|foot|eye|skin|heart))\b/i;

/** Wider than the list for people: a dog that ate a grape needs a page behind the answer too. */
const UNWELL = /\b(?:sick|ill|unwell|limp\w*|lame\w*|itch\w*|scab\w*|arthriti\w*|paraly\w*|disease\w*|illness\w*|virus\w*|parvo\w*|rabies|distemper|remed(?:y|ies)|meds?|drugs?|medicate\w*|sedat\w*|worming|deworm\w*|hurt\w*|injur\w*|ate|eat(?:en|ing|s)?|swallow\w*|chew\w*|lick\w*|toxic|safe|dangerous|harmful|cancer\w*|tumou?rs?|lumps?|swollen|swelling|cough\w*|sneez\w*|wheez\w*|pant(?:s|ing)?|breath\w*|worms?|fleas?|ticks?|mites?|mange|ringworm|lethargic|collaps\w*|shak(?:es|ing)|trembl\w*|drool\w*|bloat\w*|constipat\w*|blood\w*|bit|bitten|bites?|sting|stung|cuts?|bruis\w*|dying|die|pee\w*|poop\w*|urin\w*|eyes?|ears?|teeth|tooth|hot|cold|overheat\w*|tylenol|advil|aleve|naproxen|benadryl|melatonin|xylitol|chocolate|grapes?|raisins?|onions?|garlic|antifreeze)\b/i;

export function animalIn(question: string): string | null {
  let rest = question;
  for (const pattern of PERSON_HURT) rest = rest.replace(pattern, " ");
  rest = rest.replace(BITE, " ");
  if (!ANIMAL.test(rest)) return null;
  // The first one named is the patient: "my cat ate the dog's tablets".
  let found: { kind: string; at: number } | null = null;
  for (const [kind, words] of KINDS) {
    const at = rest.search(new RegExp(`\\b(?:${words})\\b`, "i"));
    if (at >= 0 && (!found || (at < found.at && kind !== "pet") || (found.kind === "pet" && kind !== "pet"))) found = { kind, at };
  }
  return found?.kind ?? null;
}

/** "How much can I give him?" still means the dog from the question before. */
export function animalPatient(question: string, earlier: readonly string[]): string | null {
  const here = animalIn(question);
  if (here) return here;
  if (FOR_PERSON.test(question)) return null;
  for (const past of earlier.slice(-4).reverse()) {
    const kind = animalIn(past);
    if (kind) return kind;
    if (FOR_PERSON.test(past)) return null;
  }
  return null;
}

export function animalUnwell(question: string): boolean {
  return UNWELL.test(question);
}

const PEOPLE_BOOK = /medline|mdwiki|medicine/;
export const VET_BOOK = /wikivet|stackexchange_pets/;

export function forPeopleOnly(packId: string): boolean {
  return PEOPLE_BOOK.test(packId);
}

/** A page counts only when it says which animal it means. */
export function mentionsAnimal(kind: string, text: string): boolean {
  const words = kind === "pet" ? ANY : KINDS.find(([name]) => name === kind)?.[1] ?? ANY;
  return new RegExp(`\\b(?:${words})\\b`, "i").test(text);
}

const COUNT = "(?:\\d+(?:[.,/]\\d+)?|half|quarter|one|two|three|four|five|six|eight|ten|a|an)";
const UNIT = "(?:mg|milligrams?|mcg|µg|micrograms?|g|grams?|ml|millilit(?:er|re)s?|cc|iu|units?|tablets?|pills?|capsules?|caplets?|drops?|teaspoons?|tablespoons?|tsp|tbsp)";
const AMOUNT = new RegExp(`\\b${COUNT}(?:\\s*(?:-|–|to)\\s*${COUNT})?(?:\\s+of)?(?:\\s+an?)?(?:\\s+[a-z-]+){0,2}[\\s-]*${UNIT}\\b`, "i");

export function givesAmount(answer: string): boolean {
  return AMOUNT.test(answer);
}

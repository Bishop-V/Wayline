import type { ExpressionSpecification } from 'maplibre-gl';

// Road labels shorten English street words the way Google Maps does: the street type at the end of the
// name ("53 Street NW" reads "53 St NW"), a spelled-out direction after it ("Park Avenue South" reads
// "Park Ave S"), a direction before a typed name ("East 42nd Street" reads "E 42nd St") and a numbered
// highway ("Highway 1" reads "Hwy 1"). A word that starts the name stays whole ("Avenue Road" reads
// "Avenue Rd"), and street types Google spells out, such as Gate, Way, Close or Green, stay as they are.
// Only map labels change: search results and place addresses keep the full name.

/** The street types Google shortens, in the forms it draws (USPS and Canada Post style, without the full stop). */
export const streetTypes: Record<string, string> = {
  Alley: 'Aly', Avenue: 'Ave', Boulevard: 'Blvd', Circle: 'Cir', Court: 'Ct', Crescent: 'Cres', Drive: 'Dr',
  Expressway: 'Expy', Freeway: 'Fwy', Highway: 'Hwy', Lane: 'Ln', Parkway: 'Pkwy', Place: 'Pl', Plaza: 'Plz',
  Road: 'Rd', Square: 'Sq', Street: 'St', Terrace: 'Ter', Trail: 'Trl', Turnpike: 'Tpke',
};

export const streetDirections: Record<string, string> = {
  North: 'N', South: 'S', East: 'E', West: 'W', Northeast: 'NE', Northwest: 'NW', Southeast: 'SE', Southwest: 'SW',
  N: 'N', S: 'S', E: 'E', W: 'W', NE: 'NE', NW: 'NW', SE: 'SE', SW: 'SW',
};

const longDirections = Object.keys(streetDirections).filter((word) => word.length > 2);
const digits = [...'0123456789'];

/** Where `text` ends with one of `endings` (" Street"), the start of that ending, else its length. */
function endingStart(text: string, endings: string[]) {
  const ending = endings.filter((end) => text.length >= end.length && text.endsWith(end))
    .sort((a, b) => b.length - a.length)[0];
  return ending ? text.length - ending.length : text.length;
}

const typeEndings = Object.keys(streetTypes).map((word) => ' ' + word);
const directionEndings = Object.keys(streetDirections).map((word) => ' ' + word);
const directionPrefixes = longDirections.map((word) => word + ' ');

/** The name as Google Maps would label the road. */
export function shortStreetName(name: string): string {
  const tailStart = endingStart(name, directionEndings);
  const base = name.slice(0, tailStart);
  const tail = name.slice(tailStart);
  const typeStart = endingStart(base, typeEndings);
  const rest = base.slice(0, typeStart);
  const typeWord = base.slice(typeStart);
  const typed = typeStart < base.length;
  let start = rest;
  const prefix = directionPrefixes.filter((word) => rest.length > word.length && rest.startsWith(word))
    .sort((a, b) => b.length - a.length)[0];
  if (typed && prefix) start = streetDirections[prefix.trim()] + ' ' + rest.slice(prefix.length);
  else if (rest.length > 8 && rest.startsWith('Highway ') && digits.includes(rest[8])) start = 'Hwy ' + rest.slice(8);
  const shortType = typed ? ' ' + streetTypes[typeWord.slice(1)] : typeWord;
  const shortTail = tail && (typed || base.includes(' ')) ? ' ' + streetDirections[tail.slice(1)] : tail;
  return start + shortType + shortTail;
}

type Expr = ExpressionSpecification;

/** The MapLibre expression for `endingStart`: checks the longest endings first. */
function endingStartExpr(text: Expr, length: Expr, endings: string[]): Expr {
  const lengths = [...new Set(endings.map((end) => end.length))].sort((a, b) => b - a);
  const cases = lengths.flatMap((size) => [
    ['all', ['>=', length, size],
      ['in', ['slice', text, ['-', length, size]], ['literal', endings.filter((end) => end.length === size)]]],
    ['-', length, size],
  ]);
  return ['case', ...cases, length] as unknown as Expr;
}

function matchExpr(input: Expr, table: [string, string][], fallback: Expr | string): Expr {
  return ['match', input, ...table.flat(), fallback] as unknown as Expr;
}

/** The MapLibre expression for `shortStreetName`, applied to the string that `name` evaluates to. */
export function shortStreetNameExpression(name: Expr): Expr {
  const v = (id: string) => ['var', id] as Expr;
  const prefixLengths = [...new Set(directionPrefixes.map((word) => word.length))].sort((a, b) => b - a);
  const typed: Expr = ['<', v('typeStart'), v('baseLength')];
  const start: Expr = ['case',
    ...prefixLengths.flatMap((size) => {
      const words = directionPrefixes.filter((word) => word.length === size);
      const head: Expr = ['slice', v('rest'), 0, size];
      return [
        ['all', typed, ['>', ['length', v('rest')], size], ['in', head, ['literal', words]]],
        ['concat', matchExpr(head, words.map((word) => [word, streetDirections[word.trim()] + ' ']), ''),
          ['slice', v('rest'), size]],
      ];
    }),
    ['all', ['>', ['length', v('rest')], 8], ['==', ['slice', v('rest'), 0, 8], 'Highway '],
      ['in', ['slice', v('rest'), 8, 9], ['literal', digits]]],
    ['concat', 'Hwy ', ['slice', v('rest'), 8]],
    v('rest'),
  ] as unknown as Expr;
  const shortType = matchExpr(v('typeWord'),
    Object.entries(streetTypes).map(([word, short]) => [' ' + word, ' ' + short]), v('typeWord'));
  const shortTail: Expr = ['case', ['any', typed, ['in', ' ', v('base')]],
    matchExpr(v('tail'), Object.entries(streetDirections).map(([word, short]) => [' ' + word, ' ' + short]), v('tail')),
    v('tail')];
  return ['let', 'name', ['to-string', name],
    ['let', 'nameLength', ['length', v('name')],
      ['let', 'tailStart', endingStartExpr(v('name'), v('nameLength'), directionEndings),
        ['let', 'base', ['slice', v('name'), 0, v('tailStart')], 'tail', ['slice', v('name'), v('tailStart')],
          ['let', 'baseLength', ['length', v('base')],
            ['let', 'typeStart', endingStartExpr(v('base'), v('baseLength'), typeEndings),
              ['let', 'rest', ['slice', v('base'), 0, v('typeStart')], 'typeWord', ['slice', v('base'), v('typeStart')],
                ['concat', start, shortType, shortTail]]]]]]]] as unknown as Expr;
}

const labelName: Expr = ['coalesce', ['get', 'name:en'], ['get', 'pgf:name'], ['get', 'name']];

/**
 * Shortens the English name wherever a road label's text field draws it, leaving other scripts as they are.
 * The name is shortened once, in a `let` around the field, so the style stays small: every place the field
 * reads the English name takes the short form when the road has one.
 *
 * For a map in another `language`, the road's name in that language is never shortened, as the street words
 * here are English; where the road has none, the label falls back to the same name an English map would draw,
 * shortened the same way.
 */
export function withShortStreetNames(field: unknown, language = 'en'): unknown {
  const english = (node: unknown) => Array.isArray(node) && node[0] === 'get' && node[1] === 'name:en';
  const own = JSON.stringify(['coalesce', ['get', `name:${language}`], ['get', 'pgf:name'], ['get', 'name']]);
  let used = false;
  const replace = (node: unknown): unknown => {
    if (!Array.isArray(node)) return node;
    if (language !== 'en' && JSON.stringify(node) === own) {
      used = true;
      return ['coalesce', ['get', `name:${language}`], ['var', 'streetName']];
    }
    if (english(node) || (node[0] === 'coalesce' && english(node[1]))) {
      used = true;
      if (JSON.stringify(node) === JSON.stringify(labelName)) return ['var', 'streetName'];
      return ['case', ['has', 'name:en'], ['var', 'streetName'], node];
    }
    return node.map(replace);
  };
  const body = replace(field);
  return used ? ['let', 'streetName', shortStreetNameExpression(labelName), body] : field;
}

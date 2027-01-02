import { findClosest } from "../repl/replParser.js";

/** The names of settings that a person can have meant, at most three: with the typed word in them, or with a few other letters. */
export function nearestSettings(typed: string, names: readonly string[]): readonly string[] {
  const word = typed.toLowerCase().replace(/[\s_]+/g, "-").slice(0, 80), last = (name: string): string => name.slice(name.indexOf(".") + 1);
  if (word === "") return [];
  const sure = [...names.filter(name => last(name) === word), ...(word.length > 2 ? names.filter(name => name.includes(word)) : [])];
  const near = sure.length > 0 ? sure : [...findClosest(word, [...names], 3), ...names.filter(name => findClosest(word, [last(name)], word.length < 5 ? 1 : 2).length > 0)];
  return [...new Set(near)].slice(0, 3);
}

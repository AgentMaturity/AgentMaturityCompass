/** "(^|\s)sudo(\s|$)" and "^git\s+push(\s|$)" are how the signed list writes "sudo" and "git push". Any other pattern stays as it is. The server reads the list with this too. */
export function patternWords(pattern) {
  const plain = /^(?:\(\^\|\\s\)|\^)((?:\\s\+|\\\W|[^\\^$.*+?()[\]{}|])+)\(\\s\|\$\)$/.exec(pattern)?.[1];
  return plain === undefined ? pattern : plain.replaceAll("\\s+", " ").replace(/\\(\W)/g, "$1");
}

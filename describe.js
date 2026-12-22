// What the actions of safari_run_script take, for its step {do:"help"}. An agent that has only that one tool's definition
// loaded finds every other tool here, and pays for the ones it asks about.
const firstSentence = (text) => String(text ?? "").split(/(?<=[.!?])(?<!\b(?:e\.g|i\.e|etc)\.)\s/)[0];

/** One action with everything it takes, or the actions that a word is about; all of them without a word. */
export function describe(actions, word = "") {
  const named = [...actions].map(([name, action]) => [name.replace(/^safari_/, ""), action]);
  const [name, action] = named.find(([one]) => one === word) || [];
  if (action) {
    const takes = Object.entries(action.shape).filter(([key]) => key !== "receipt")
      .map(([key, type]) => `  ${key}${type.isOptional() ? "" : " (needed)"}: ${type.description ?? ""}`);
    return [`${name}: ${action.description}`, ...(takes.length ? takes : ["  It takes nothing."])].join("\n");
  }
  const about = named.filter(([one, { description }]) => `${one} ${description}`.toLowerCase().includes(word.toLowerCase()));
  if (!about.length) return `No action is about "${word}". {do:"help"} lists them all.`;
  if (about.length > 12) return about.map(([one]) => one).join(" ");
  return about.map(([one, { description }]) => `${one}: ${firstSentence(description)}`).join("\n");
}

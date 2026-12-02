/** The T3 Code app process, which runs Claude, Codex and pi as providers. */
export const isT3App = (command: string) => /\/T3 Code[^/]*\.app\/Contents\/MacOS\//.test(command);

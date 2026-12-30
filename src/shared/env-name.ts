/** What is wrong with an environment variable's name, or null. The names
 *  programs read; Windows allows more, but none an agent would ask for. */
export function envNameProblem(name: string): string | null {
  if (!name) return 'Type the variable\'s name.';
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? null : 'A name has only letters, digits and _, and doesn\'t start with a digit.';
}

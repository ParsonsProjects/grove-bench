/** An address up to the end of its sign-in: `https://`, then everything
 *  before the last @ of the host part (a password may hold an @ too). */
const URL_SIGN_IN = /\b([a-z][a-z\d+.-]*:\/\/)[^\s/?#]*@/gi;

/** `text` with the sign-in taken out of each address in it:
 *  `https://user:token@host/x` becomes `https://host/x`. git does this in
 *  most of its messages, but not in all: a failed submodule clone, and a
 *  password it couldn't ask for, name the address as the config has it. */
export function withoutUrlSignIns(text: string): string {
  return text.replace(URL_SIGN_IN, '$1');
}

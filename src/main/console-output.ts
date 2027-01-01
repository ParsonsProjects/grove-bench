/**
 * What a command line wrote, as text. Node, git and npm write UTF-8, while
 * cmd.exe's own commands and many older Windows programs write in the PC's
 * console code page, so an "é" of theirs isn't valid UTF-8. Telling them
 * apart here, rather than setting the console to UTF-8 (chcp 65001), leaves
 * the user's own programs running as they do in a terminal.
 */
import path from 'node:path';
import { logger } from './logger.js';
import { runInAgentHost } from './process-host-run.js';

/** Console code pages TextDecoder knows, by the name it has for them. */
const DECODERS: Record<number, string> = {
  866: 'ibm866', 874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 1258: 'windows-1258',
};

/** Those it doesn't: their characters from 0x80 up. */
const TABLES: Record<number, string> = {
  // United States
  437: 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0',
  // Greek
  737: 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩαβγδεζηθικλμνξοπρσςτυφχψ░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀ωάέήϊίόύϋώΆΈΉΊΌΎΏ±≥≤ΪΫ÷≈°∙·√ⁿ²■\u00a0',
  // Baltic
  775: 'ĆüéāäģåćłēŖŗīŹÄÅÉæÆōöĢ¢ŚśÖÜø£Ø×¤ĀĪóŻżź”¦©®¬½¼Ł«»░▒▓│┤ĄČĘĖ╣║╗╝ĮŠ┐└┴┬├─┼ŲŪ╚╔╩╦╠═╬Žąčęėįšųūž┘┌█▄▌▐▀ÓßŌŃõÕµńĶķĻļņĒŅ’\u00ad±“¾¶§÷„°∙·¹³²■\u00a0',
  // Western Europe
  850: 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0',
  // Central Europe
  852: 'ÇüéâäůćçłëŐőîŹÄĆÉĹĺôöĽľŚśÖÜŤťŁ×čáíóúĄąŽžĘę¬źČş«»░▒▓│┤ÁÂĚŞ╣║╗╝Żż┐└┴┬├─┼Ăă╚╔╩╦╠═╬¤đĐĎËďŇÍÎě┘┌█▄ŢŮ▀ÓßÔŃńňŠšŔÚŕŰýÝţ´\u00ad˝˛ˇ˘§÷¸°¨˙űŘř■\u00a0',
  // Turkish
  857: 'ÇüéâäàåçêëèïîıÄÅÉæÆôöòûùİÖÜø£ØŞşáíóúñÑĞğ¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ºªÊËÈ\ufffdÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµ\ufffd×ÚÛÙìÿ¯´\u00ad±\ufffd¾¶§÷¸°¨·¹³²■\u00a0',
};

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/**
 * `output` holds a byte per character (SpawnRequest.encoding 'latin1'). Each
 * line that isn't UTF-8 is read in the PC's console code page, or when that
 * isn't known as UTF-8 all the same. `cut`: it is the end of a longer one,
 * so may start inside a character.
 */
export async function decodeConsoleOutput(output: string, { cut = false } = {}): Promise<string> {
  const bytes = output.split('\n');
  const lines = bytes.map(utf8);
  // Cut inside a character of UTF-8: that one goes.
  if (cut) lines[0] ??= utf8(bytes[0].replace(/^[\x80-\xbf]{1,3}/, ''));
  if (lines.every((line) => line !== null)) return lines.join('\n');
  const codePage = await consoleCodePage();
  // In a code page only what follows a space or the like surely starts a character.
  if (cut) bytes[0] = bytes[0].slice(Math.max(0, bytes[0].search(/[^\x30-\xff]/)));
  return lines.map((line, i) => line ?? decodeMixed(codePage, bytes[i])).join('\n');
}

function utf8(line: string): string | null {
  try {
    return strictUtf8.decode(Buffer.from(line, 'latin1'));
  } catch {
    return null;
  }
}

/** A character of UTF-8 that isn't ASCII, a byte per character. */
const UTF8_CHAR = '(?:[\\xc2-\\xdf][\\x80-\\xbf]|\\xe0[\\xa0-\\xbf][\\x80-\\xbf]|[\\xe1-\\xec\\xee\\xef][\\x80-\\xbf]{2}|\\xed[\\x80-\\x9f][\\x80-\\xbf]'
  + '|\\xf0[\\x90-\\xbf][\\x80-\\xbf]{2}|[\\xf1-\\xf3][\\x80-\\xbf]{3}|\\xf4[\\x80-\\x8f][\\x80-\\xbf]{2})';
const UTF8_CHARS = new RegExp(`(${UTF8_CHAR}+)`);
const UNFINISHED = new RegExp(`(?:^|[^\\x80-\\xff])${UTF8_CHAR}*([\\xc2-\\xf4]|[\\xe0-\\xf4][\\x80-\\xbf]|[\\xf0-\\xf4][\\x80-\\xbf]{2})$`);

/** The start of a character of UTF-8 that `chunk` ends with, or ''. */
export const unfinishedChar = (chunk: string): string => UNFINISHED.exec(chunk)?.[1] ?? '';

/** The code pages whose text hardly ever has bytes that could be UTF-8: in
 *  Latin letters, two with accents seldom meet. */
const LATIN = new Set([437, 775, 850, 852, 857]);

/**
 * A line that isn't all UTF-8. One that nearly is got a few bytes from
 * another program: only those are in the code page. Else all of it is. In
 * Chinese or Russian, say, many bytes could be UTF-8 by chance, in a short
 * line six for each that couldn't: it takes more than that there.
 */
function decodeMixed(codePage: number | null, line: string): string {
  // Every other part is UTF-8.
  const parts = line.split(UTF8_CHARS);
  const count = (from: number) => parts.filter((_, i) => i % 2 === from).join('').replace(/[^\x80-\xff]/g, '').length;
  const nearly = codePage !== null && count(1) >= count(0) * (LATIN.has(codePage) ? 2 : 8);
  if (!nearly) return decodeIn(codePage, Buffer.from(line, 'latin1'));
  return parts.map((part, i) => {
    const bytes = Buffer.from(part, 'latin1');
    return i % 2 === 1 ? bytes.toString('utf-8') : decodeIn(codePage, bytes);
  }).join('');
}

function decodeIn(codePage: number | null, bytes: Buffer): string {
  const table = codePage === null ? undefined : TABLES[codePage];
  if (table) return Array.from(bytes, (b) => (b < 0x80 ? String.fromCharCode(b) : table[b - 0x80])).join('');
  return new TextDecoder((codePage !== null && DECODERS[codePage]) || 'utf-8').decode(bytes);
}

/** The code page new consoles on this PC start with. Null when it can't be
 *  read. */
async function consoleCodePage(): Promise<number | null> {
  if (process.platform !== 'win32') return null;
  try {
    const reg = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
    const { stdout } = await runInAgentHost(reg, ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'OEMCP'], { timeout: 5_000, idempotent: true });
    const found = /OEMCP\s+REG_SZ\s+(\d+)/.exec(String(stdout));
    return found ? Number(found[1]) : null;
  } catch (e) {
    logger.warn("Couldn't read the console's code page:", e);
    return null;
  }
}

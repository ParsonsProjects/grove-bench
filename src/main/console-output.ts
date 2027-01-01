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
 * isn't known as UTF-8 all the same.
 */
export async function decodeConsoleOutput(output: string): Promise<string> {
  const lines = output.split('\n').map((line) => {
    const bytes = Buffer.from(line, 'latin1');
    try {
      return strictUtf8.decode(bytes);
    } catch {
      return bytes;
    }
  });
  if (lines.every((line) => typeof line === 'string')) return lines.join('\n');
  const codePage = await consoleCodePage();
  return lines.map((line) => (typeof line === 'string' ? line : decodeIn(codePage, line))).join('\n');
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

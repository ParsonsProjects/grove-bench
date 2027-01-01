import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte';
import type { ChatMessage } from '../stores/messages.svelte.js';
import TurnStep from './TurnStep.svelte';

afterEach(cleanup);

const COMMAND = `node scripts/check.mjs ${'--file src/a/very/long/path.ts '.repeat(20)}\necho done`;
const ran: ChatMessage = { kind: 'tool_call', id: 'm1', toolName: 'Bash', toolUseId: 't1', toolInput: { command: COMMAND }, uuid: 'a1', pending: false, result: 'ok' };

describe('TurnStep', () => {
  it('cuts a long command to one line, and shows all of it while the step is open', async () => {
    render(TurnStep, { sessionId: 's1', msg: ran });
    const line = screen.getByRole('button', { name: /^Ran:/ });
    const command = [...line.querySelectorAll('span')].at(-1)!;
    expect(command.textContent).toBe(COMMAND);
    expect(command).toHaveClass('truncate');
    await fireEvent.click(line);
    expect(command).not.toHaveClass('truncate');
    expect(command).toHaveClass('whitespace-pre-wrap');
    expect(screen.getByText('ok')).toBeInTheDocument();
    await fireEvent.click(line);
    expect(command).toHaveClass('truncate');
  });
});

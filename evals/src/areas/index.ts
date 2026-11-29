/** Every chat case, by area. */
import type { ChatCase } from '../harness/chat.js';
import { TOOL_CASES } from './chat-tools.js';
import { DRAFTING_CASES } from './drafting.js';
import { INJECTION_CASES } from './injection.js';
import { LONG_CONTEXT_CASES } from './long-context.js';
import { MULTISTEP_CASES } from './multistep.js';

export const CHAT_CASES: ChatCase[] = [...TOOL_CASES, ...MULTISTEP_CASES, ...DRAFTING_CASES, ...INJECTION_CASES, ...LONG_CONTEXT_CASES];

/**
 * MCP3: apps_connect, the chat's way to offer connecting an app. Draft tier: it only posts a card
 * (Shell.offerAppConnect), matched to the app catalog by name in code, whose button opens
 * Settings on Connections. Connecting itself is the user's sign-in on the app's own page there,
 * then Save; there is no tool that adds an app, and nothing here takes an address.
 */
import { toolByName } from '../tools/definitions.js';
import type { RegisteredTool } from '../tools/registry.js';

export function appConnectTool(o: { offer: (text: string, untrustedInView: boolean) => { name: string; known: boolean } | null; userName: string }): RegisteredTool {
  return {
    def: toolByName('apps_connect')!,
    label: 'Getting the app ready to connect…',
    async handler(args, ctx) {
      const { app } = args as { app: string };
      const r = o.offer(app, ctx.untrustedInContext);
      if (!r) return 'Error: connecting apps isn’t available here. Tell the user to open Settings, then Connections.';
      return r.known
        ? `A card to connect ${r.name} is shown to ${o.userName}, with a Connect button that opens Settings. Nothing is connected yet: ${o.userName} signs in on ${r.name}'s own page there. Say this in one short line.`
        : `Astra doesn't know that app by name. A card is shown to ${o.userName} that opens Settings, where they can pick an app or add one by its web address. Say this in one short line.`;
    },
  };
}

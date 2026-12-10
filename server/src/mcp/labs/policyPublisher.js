// Publishes an in-memory policy revision and sends notifications/resources/updated to every
// live Policy server session that subscribed to that policy URI.
import { publishPolicyRevision, resetPolicyOverlay } from '../data/policyLibrary.js';
import { notifyPolicyUpdated } from '../servers/policyServer.js';
import { liveKits } from '../servers/catalog.js';

export async function publishPolicy(policyId, text, extraKits = []) {
  const policy = publishPolicyRevision(policyId, text);
  if (!policy) throw Object.assign(new Error(`Unknown policy ${policyId}`), { status: 404 });
  let notified = 0;
  for (const kit of [...liveKits('policy'), ...extraKits]) {
    try { if (await notifyPolicyUpdated(kit, policyId)) notified++; } catch { /* session closed: subscription is gone */ }
  }
  return { policy, sessionsNotified: notified };
}

export { resetPolicyOverlay };

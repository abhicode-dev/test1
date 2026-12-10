// Object-level authorisation for lookups by object id (loan, payment, treatment account).
// "Not found" and "belongs to another customer" return the SAME code and message, so the
// response cannot be used as an oracle to discover other customers' records.
import { AccessDenied } from '../core/auth.js';
import { NotFound } from '../data/bankingData.js';

export async function fetchOwned(ctx, label, fetch, ownerOf) {
  let obj;
  try { obj = await fetch(); }
  catch (e) {
    if (e instanceof NotFound) throw new AccessDenied(`${label} not found or not accessible.`, 'NOT_FOUND_OR_FORBIDDEN');
    throw e;
  }
  try { ctx.requireCustomer(ownerOf(obj)); }
  catch { throw new AccessDenied(`${label} not found or not accessible.`, 'NOT_FOUND_OR_FORBIDDEN'); }
  return obj;
}

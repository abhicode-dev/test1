import express from 'express';

export function createTreatmentRouter(service) {
  const router = express.Router();
  const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  router.get('/account-types', (req, res) => res.json({ account_types: service.accountTypes() }));
  router.get('/accounts', wrap(async (req, res) => res.json(await service.listAccounts(req.query.customer_id))));
  router.get('/accounts/:id', wrap(async (req, res) => res.json(await service.getAccount(req.params.id))));
  router.post('/accounts', wrap(async (req, res) => res.status(201).json(await service.createAccount(req.body))));
  router.put('/accounts/:id/interest-pause', wrap(async (req, res) => res.json(await service.setInterestPause(req.params.id, req.body?.answer))));
  router.put('/accounts/:id/change-account', wrap(async (req, res) => res.json(await service.setChangeAccount(req.params.id, req.body?.answer))));
  router.post('/accounts/:id/add-action', wrap(async (req, res) => res.json(await service.addAction(req.params.id, req.body?.outcome, req.body?.note))));
  router.put('/cards/:id/in-order', wrap(async (req, res) => res.json(await service.setCardInOrder(req.params.id, req.body?.answer))));
  router.get('/budget', wrap(async (req, res) => res.json(await service.budget(req.query.customer_id))));

  return router;
}

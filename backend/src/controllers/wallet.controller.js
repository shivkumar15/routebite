import { getWalletSummary } from '../services/wallet.service.js';

export async function getMyWallet(req, res, next) {
  try {
    const summary = await getWalletSummary(req.auth.userId);
    res.status(200).json({
      success: true,
      ...summary,
    });
  } catch (error) {
    next(error);
  }
}

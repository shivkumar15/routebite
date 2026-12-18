import {
  addPartnerBankDetails,
  adminVerifyPartnerBankDetails,
  changePartnerBankDetails,
  getPartnerBankDetails,
  requestPartnerBankChangeOtp,
} from '../services/partner-bank.service.js';

export async function getMyBankDetails(req, res, next) {
  try {
    const bankDetails = await getPartnerBankDetails(req.auth.partnerId);
    res.status(200).json({ success: true, data: { bankDetails } });
  } catch (error) {
    next(error);
  }
}

export async function createMyBankDetails(req, res, next) {
  try {
    const bankDetails = await addPartnerBankDetails({
      partnerId: req.auth.partnerId,
      userId: req.auth.userId,
      accountHolderName: req.body.accountHolderName,
      accountNumber: req.body.accountNumber,
      confirmAccountNumber: req.body.confirmAccountNumber,
      ifsc: req.body.ifsc,
      bankName: req.body.bankName,
    });
    res.status(201).json({ success: true, data: { bankDetails } });
  } catch (error) {
    next(error);
  }
}

export async function requestBankChangeOtp(req, res, next) {
  try {
    const result = await requestPartnerBankChangeOtp(req.auth.userId);
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
}

export async function updateMyBankDetails(req, res, next) {
  try {
    const bankDetails = await changePartnerBankDetails({
      partnerId: req.auth.partnerId,
      userId: req.auth.userId,
      password: req.body.password,
      otp: req.body.otp,
      accountHolderName: req.body.accountHolderName,
      accountNumber: req.body.accountNumber,
      confirmAccountNumber: req.body.confirmAccountNumber,
      ifsc: req.body.ifsc,
      bankName: req.body.bankName,
    });
    res.status(200).json({ success: true, data: { bankDetails } });
  } catch (error) {
    next(error);
  }
}

export async function verifyPartnerBankByAdmin(req, res, next) {
  try {
    const bankDetails = await adminVerifyPartnerBankDetails({
      partnerId: req.params.partnerId,
      adminUserId: req.auth.userId,
      status: req.body.status,
      reason: req.body.reason ?? '',
    });
    res.status(200).json({ success: true, data: { bankDetails } });
  } catch (error) {
    next(error);
  }
}

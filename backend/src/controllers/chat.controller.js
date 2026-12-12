import {
  getConversationDetails,
  getConversationMessages,
  markConversationRead,
  sendChatMessage,
} from '../services/chat.service.js';

export async function detail(req, res, next) {
  try {
    const result = await getConversationDetails({
      orderId: req.params.orderId,
      userId: req.auth.userId,
    });

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function listMessages(req, res, next) {
  try {
    const result = await getConversationMessages({
      orderId: req.params.orderId,
      userId: req.auth.userId,
      before: req.query.before ?? null,
      limit: req.query.limit ?? null,
    });

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function sendMessage(req, res, next) {
  try {
    const result = await sendChatMessage({
      orderId: req.params.orderId,
      userId: req.auth.userId,
      message: req.body.message,
      clientMessageId: req.body.clientMessageId ?? null,
    });

    res.status(result.deduplicated ? 200 : 201).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function markRead(req, res, next) {
  try {
    const result = await markConversationRead({
      orderId: req.params.orderId,
      userId: req.auth.userId,
    });

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

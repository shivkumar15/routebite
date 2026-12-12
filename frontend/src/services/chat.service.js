import api from '../api/axios.js';

export async function getChatConversation(orderId) {
  const { data } = await api.get(`/orders/${orderId}/chat`);
  return data.data.conversation;
}

export async function getChatMessages(orderId, { before = null, limit = 30 } = {}) {
  const params = { limit };
  if (before) params.before = before;
  const { data } = await api.get(`/orders/${orderId}/chat/messages`, { params });
  return data.data;
}

export async function sendChatMessage(orderId, { message, clientMessageId }) {
  const { data } = await api.post(`/orders/${orderId}/chat/messages`, {
    message,
    clientMessageId,
  });
  return data.data.message;
}

export async function markChatRead(orderId) {
  const { data } = await api.post(`/orders/${orderId}/chat/read`);
  return data.data;
}

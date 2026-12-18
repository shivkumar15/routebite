import { getSocketServer } from '../socket/index.js';

export function emitToCustomer(customerId, eventName, payload) {
  if (!customerId) return;
  getSocketServer()?.to(`user:${customerId}`).emit(eventName, payload);
}

export function emitToPartner(partnerId, eventName, payload) {
  if (!partnerId) return;
  getSocketServer()?.to(`partner:${partnerId}`).emit(eventName, payload);
}

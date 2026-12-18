import axios from 'axios';
import mongoose from 'mongoose';

const CONFIRM_FLAG = '--confirm-dev-db';

function assertExplicitConfirmation() {
  if (!process.argv.includes(CONFIRM_FLAG)) {
    console.error(
      `Refusing to create rehearsal fixtures without ${CONFIRM_FLAG}.\n` +
        `Run: node scripts/rehearse-refund-idempotency.js ${CONFIRM_FLAG}`,
    );
    process.exit(2);
  }

  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to run refund rehearsal with NODE_ENV=production.');
    process.exit(2);
  }
}

function point(longitude, latitude) {
  return { type: 'Point', coordinates: [longitude, latitude] };
}

async function run() {
  assertExplicitConfirmation();

  process.env.RAZORPAY_KEY_ID ??= 'rzp_test_rehearsal';
  process.env.RAZORPAY_KEY_SECRET ??= 'rzp_test_rehearsal_secret';

  const [
    { connectDatabase },
    { DELIVERY_TYPE, ORDER_STATUS },
    { PAYMENT_STATUS },
    { Order },
    { Payment },
    { User },
    { refundOrderPayment },
  ] = await Promise.all([
    import('../src/config/db.js'),
    import('../src/constants/order.constants.js'),
    import('../src/constants/payment.constants.js'),
    import('../src/models/order.model.js'),
    import('../src/models/payment.model.js'),
    import('../src/models/user.model.js'),
    import('../src/services/refund.service.js'),
  ]);

  await connectDatabase();

  const suffix = Date.now();
  const originalAxiosPost = axios.post;
  let razorpayRefundCalls = 0;

  axios.post = async (url) => {
    if (url.includes('/refund')) {
      razorpayRefundCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 40));
      return {
        data: {
          id: `rfnd_rehearsal_${suffix}`,
          amount: 25000,
          currency: 'INR',
          status: 'processed',
        },
      };
    }
    throw new Error(`Unexpected HTTP call in rehearsal: ${url}`);
  };

  let customer = null;
  let order = null;
  let payment = null;

  try {
    customer = await User.create({
      name: 'Refund Rehearsal Customer',
      email: `refund-rehearsal-${suffix}@example.com`,
      phone: `+9199${String(suffix).slice(-8)}`,
      passwordHash: 'rehearsal-not-used-for-login',
      emailVerified: true,
    });

    order = await Order.create({
      customerId: customer._id,
      status: ORDER_STATUS.CANCELLED,
      vendorDisplayName: 'Rehearsal Chaat',
      requestedItems: '1x Chaat',
      pickupText: 'Pickup',
      pickup: point(81.84, 25.43),
      dropText: 'Drop',
      drop: point(81.85, 25.44),
      deliveryType: DELIVERY_TYPE.ASAP,
      pricing: {
        estimatedFoodCostPaise: 20000,
        customerDeliveryChargePaise: 4000,
        platformFeePaise: 1000,
        estimatedCustomerTotalPaise: 25000,
      },
    });

    payment = await Payment.create({
      orderId: order._id,
      customerId: customer._id,
      status: PAYMENT_STATUS.CONFIRMED,
      activeAttempt: false,
      amountPaise: 25000,
      idempotencyKey: `rehearsal_pay_${suffix}`,
      providerOrderId: `order_rehearsal_${suffix}`,
      providerPaymentId: `pay_rehearsal_${suffix}`,
      confirmedAt: new Date(),
    });

    const [r1, r2] = await Promise.all([
      refundOrderPayment(order._id, 'Rehearsal concurrent refund 1'),
      refundOrderPayment(order._id, 'Rehearsal concurrent refund 2'),
    ]);

    const finalPayment = await Payment.findById(payment._id).lean();
    if (razorpayRefundCalls !== 1 || finalPayment.status !== PAYMENT_STATUS.REFUNDED) {
      throw new Error(
        `Expected 1 Razorpay call and REFUNDED status, got calls=${razorpayRefundCalls}, status=${finalPayment.status}`,
      );
    }

    console.log('Refund idempotency rehearsal PASSED:', {
      razorpayRefundCalls,
      paymentStatus: finalPayment.status,
      providerRefundId: finalPayment.providerRefundId,
      firstResultRefunded: r1.refunded,
      secondResultRefunded: r2.refunded,
    });
  } finally {
    axios.post = originalAxiosPost;
    if (payment) await Payment.deleteOne({ _id: payment._id });
    if (order) await Order.deleteOne({ _id: order._id });
    if (customer) await User.deleteOne({ _id: customer._id });
    await mongoose.connection.close();
  }
}

run().catch((error) => {
  console.error('Refund idempotency rehearsal FAILED:', error);
  process.exit(1);
});

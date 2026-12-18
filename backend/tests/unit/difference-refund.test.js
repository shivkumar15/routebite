process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';

const { MIN_REFUNDABLE_DIFFERENCE_PAISE } = await import(
  '../../src/constants/delivery.constants.js'
);
const { calculateOwedDifferencePaise } = await import(
  '../../src/services/difference-refund.service.js'
);

describe('Lower food price difference calculation', () => {
  test('returns zero when final total equals or exceeds paid amount', () => {
    expect(
      calculateOwedDifferencePaise({
        amountPaidPaise: 105000,
        finalCustomerTotalPaise: 105000,
      }),
    ).toEqual({ owedPaise: 0, refundablePaise: 0, waivedPaise: 0 });

    expect(
      calculateOwedDifferencePaise({
        amountPaidPaise: 105000,
        finalCustomerTotalPaise: 110000,
      }),
    ).toEqual({ owedPaise: 0, refundablePaise: 0, waivedPaise: 0 });
  });

  test('waives differences strictly below MIN_REFUNDABLE_DIFFERENCE_PAISE (Rs 10)', () => {
    expect(MIN_REFUNDABLE_DIFFERENCE_PAISE).toBe(1000);

    expect(
      calculateOwedDifferencePaise({
        amountPaidPaise: 105000,
        finalCustomerTotalPaise: 104001,
      }),
    ).toEqual({ owedPaise: 999, refundablePaise: 0, waivedPaise: 999 });
  });

  test('refunds exact boundary value MIN_REFUNDABLE_DIFFERENCE_PAISE (1000 paise)', () => {
    expect(
      calculateOwedDifferencePaise({
        amountPaidPaise: 105000,
        finalCustomerTotalPaise: 104000,
      }),
    ).toEqual({ owedPaise: 1000, refundablePaise: 1000, waivedPaise: 0 });
  });

  test('refunds full difference when estimate Rs 1000 and actual Rs 900 (Rs 100 owed)', () => {
    expect(
      calculateOwedDifferencePaise({
        amountPaidPaise: 105000,
        finalCustomerTotalPaise: 95000,
      }),
    ).toEqual({ owedPaise: 10000, refundablePaise: 10000, waivedPaise: 0 });
  });
});

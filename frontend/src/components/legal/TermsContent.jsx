export default function TermsContent() {
  return (
    <>
      <div className="terms-alert" role="note">
        <strong>Important Notice Regarding Unregistered Food Vendors</strong>
        <p>
          RouteBite is a route-matching and delivery facilitation platform—not a restaurant, food
          manufacturer, or merchant. Because you may request pickups from unregistered local
          shops, street stalls, or offline vendors selected by you, RouteBite does not inspect,
          control, or guarantee food freshness, hygiene, taste, or safety. By placing an order,
          you expressly accept these risks.
        </p>
      </div>

      <article className="terms-card">
        <section className="terms-section">
          <h2>1. Platform Role (Intermediary &amp; Logistics Facilitator Only)</h2>
          <p>
            RouteBite operates solely as a technology intermediary connecting customers with
            independent delivery partners to pick up items from third-party shops, stalls,
            bakeries, or vendors designated by the customer.
          </p>
          <p>
            RouteBite does not prepare, cook, package, store, inspect, taste-test, or sell food,
            and is not a Food Business Operator (FBO). The transaction for the food itself occurs
            between you and the vendor you select; RouteBite facilitates pickup and delivery only.
          </p>
        </section>

        <section className="terms-section">
          <h2>2. Unregistered Shops: Food Quality, Freshness, Taste &amp; Hygiene Risk</h2>
          <p>
            RouteBite allows you to request deliveries from local vendors that are not onboarded,
            registered, or verified on the platform. You acknowledge and agree that:
          </p>
          <ul>
            <li>
              <strong>No Quality or Taste Guarantee:</strong> Food may be stale, improperly
              stored, undercooked, overcooked, overly spicy, or taste different from what you
              expected. RouteBite makes no warranty regarding taste, freshness, portion size,
              temperature, or packaging.
            </li>
            <li>
              <strong>No Hygiene or Licensing Verification:</strong> RouteBite does not audit
              unregistered shops for FSSAI licensing, kitchen cleanliness, water quality, or
              food-handling practices.
            </li>
            <li>
              <strong>Allergens &amp; Dietary Restrictions:</strong> Unregistered vendors may not
              disclose ingredients or prevent cross-contamination (e.g., nuts, dairy, gluten,
              soy, shellfish). Customers with allergies or medical dietary conditions order at
              their sole risk.
            </li>
            <li>
              <strong>As-Is Pickup:</strong> Delivery partners collect the order as handed over by
              the vendor and are not permitted or qualified to open, taste, or test food items.
            </li>
          </ul>
        </section>

        <section className="terms-section">
          <h2>3. Customer Responsibilities &amp; Price Confirmation</h2>
          <ul>
            <li>
              You are responsible for providing an accurate pickup pin, vendor name, and clear
              item instructions.
            </li>
            <li>
              Because unregistered vendors do not publish live menus on RouteBite, the actual
              in-shop price may differ from your initial estimate. When a price confirmation
              request is triggered, you may approve the updated amount or cancel before pickup.
            </li>
            <li>
              RouteBite is not liable if a vendor is closed, out of stock, or refuses service.
            </li>
          </ul>
        </section>

        <section className="terms-section">
          <h2>4. Delivery Handover &amp; OTP Verification</h2>
          <p>
            Upon arrival at your drop-off location, please inspect the sealed/packed delivery
            before sharing your <strong>Delivery OTP</strong> with the partner. Sharing the
            Delivery OTP confirms physical receipt of the order and completes the delivery
            contract.
          </p>
        </section>

        <section className="terms-section">
          <h2>5. Refunds &amp; Cancellations</h2>
          <ul>
            <li>
              Refunds or order recoveries apply only for platform/logistics failures defined in
              RouteBite&apos;s order flow (such as no partner match, partner cancellation before
              pickup, or declined/expired price confirmation).
            </li>
            <li>
              <strong>No Refunds for Vendor Taste or Quality:</strong> Once an order has been
              purchased from your chosen unregistered vendor and delivered, RouteBite is not
              obligated to issue refunds for subjective taste, spice level, portion size, or
              staleness originating from the vendor.
            </li>
          </ul>
        </section>

        <section className="terms-section">
          <h2>6. Limitation of Liability &amp; Indemnification</h2>
          <p>
            To the maximum extent permitted by applicable law, RouteBite, its founders,
            operators, and affiliates shall not be liable for any direct, indirect, incidental,
            special, or consequential damages—including foodborne illness, allergic reaction,
            stale or spoiled food, or dissatisfaction with taste—arising from food prepared or
            sold by any unregistered or third-party vendor.
          </p>
          <p>
            In all cases, RouteBite&apos;s total aggregate liability for any claim relating to an
            order shall not exceed the platform/delivery fee actually paid to RouteBite for that
            specific order. You agree to indemnify and hold RouteBite harmless from claims arising
            from your selection of an unregistered vendor or misuse of the platform.
          </p>
        </section>

        <section className="terms-section">
          <h2>7. Delivery Partner Conduct</h2>
          <p>
            Approved delivery partners must handle packages carefully, avoid tampering, and
            deliver within a reasonable timeframe. Suspected tampering or misconduct may be
            reported through RouteBite&apos;s order support/rating flow for administrative review.
          </p>
        </section>

        <section className="terms-section">
          <h2>8. Account Verification, Modifications &amp; Governing Law</h2>
          <p>
            You must maintain accurate account details and verify your email address before
            accessing restricted features. RouteBite may update these Terms &amp; Conditions at
            any time; continued use of the platform constitutes acceptance of the updated terms.
            These terms are governed by the laws of India.
          </p>
        </section>
      </article>

      <p className="terms-footer-note">
        <strong>Disclaimer:</strong> This Terms &amp; Conditions page is tailored to RouteBite&apos;s
        intermediary and unregistered-vendor delivery model. Before launching commercially to
        the public, have a qualified legal professional review these terms against local
        food-safety (FSSAI), consumer-protection, and intermediary regulations.
      </p>
    </>
  );
}

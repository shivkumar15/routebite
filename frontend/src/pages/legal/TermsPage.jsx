import { Link } from 'react-router-dom';
import BrandMark from '../../components/common/BrandMark.jsx';
import TermsContent from '../../components/legal/TermsContent.jsx';
import '../../styles/terms.css';

export default function TermsPage() {
  return (
    <main className="terms-page">
      <header className="terms-container terms-header">
        <BrandMark />
        <Link className="terms-back-link" to="/">← Back to RouteBite</Link>
      </header>

      <div className="terms-container">
        <section className="terms-hero">
          <p className="terms-eyebrow">Legal &amp; Platform Disclosures</p>
          <h1>Terms and Conditions</h1>
          <p className="terms-meta">
            Effective Date: December 13, 2026 · Applies to all RouteBite customers and delivery partners
          </p>
        </section>

        <TermsContent />
      </div>
    </main>
  );
}

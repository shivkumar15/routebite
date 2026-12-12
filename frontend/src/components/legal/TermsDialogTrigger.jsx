import { useEffect, useState } from 'react';
import TermsContent from './TermsContent.jsx';
import '../../styles/terms.css';

function TermsDocumentIcon() {
  return (
    <svg
      className="terms-trigger-icon"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="16" y1="13" x2="8" y2="13" />
      <line x1="16" y1="17" x2="8" y2="17" />
      <line x1="10" y1="9" x2="8" y2="9" />
    </svg>
  );
}

export default function TermsDialogTrigger({
  label = 'Unregistered shop Terms & Conditions',
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return undefined;

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  return (
    <>
      <div className="terms-inline-notice">
        <button
          type="button"
          className="terms-trigger-button"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          <TermsDocumentIcon />
          <span>{label}</span>
        </button>
      </div>

      {open ? (
        <div
          className="terms-modal-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setOpen(false);
            }
          }}
        >
          <div
            className="terms-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="terms-modal-title"
          >
            <header className="terms-modal-header">
              <div>
                <p className="terms-eyebrow">Legal &amp; Platform Disclosures</p>
                <h2 id="terms-modal-title">Terms and Conditions</h2>
              </div>
              <button
                type="button"
                className="terms-modal-close"
                onClick={() => setOpen(false)}
                aria-label="Close Terms and Conditions"
              >
                ✕
              </button>
            </header>

            <div className="terms-modal-body">
              <TermsContent />
            </div>

            <footer className="terms-modal-footer">
              <button
                type="button"
                className="primary-button"
                onClick={() => setOpen(false)}
              >
                Close
              </button>
            </footer>
          </div>
        </div>
      ) : null}
    </>
  );
}

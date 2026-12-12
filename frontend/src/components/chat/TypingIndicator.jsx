export default function TypingIndicator({ typing, counterpartName }) {
  if (!typing) return null;
  return (
    <div className="chat-typing-indicator" aria-live="polite">
      {counterpartName || 'Participant'} is typing…
    </div>
  );
}

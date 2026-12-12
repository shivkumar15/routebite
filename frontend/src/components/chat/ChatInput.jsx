import { useState } from 'react';

const MAX_MESSAGE_LENGTH = 2000;

export default function ChatInput({
  disabled,
  sending,
  onSend,
  onTyping,
  onStopTyping,
}) {
  const [text, setText] = useState('');

  const trimmed = text.trim();
  const overLimit = text.length > MAX_MESSAGE_LENGTH;
  const canSend = !disabled && !sending && trimmed.length > 0 && !overLimit;

  async function submitCurrent() {
    if (!canSend) return;
    const ok = await onSend(trimmed);
    if (ok) {
      setText('');
    }
  }

  function handleKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submitCurrent();
    }
  }

  function handleChange(event) {
    setText(event.target.value);
    if (event.target.value.trim()) {
      onTyping?.();
    } else {
      onStopTyping?.();
    }
  }

  return (
    <form
      className="chat-input-bar"
      onSubmit={(event) => {
        event.preventDefault();
        submitCurrent();
      }}
    >
      <div className="chat-input-row">
        <textarea
          className="chat-textarea"
          rows={1}
          value={text}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onBlur={() => onStopTyping?.()}
          disabled={disabled}
          placeholder={
            disabled
              ? 'This delivery chat is closed and read-only.'
              : 'Write a message… (Enter to send, Shift+Enter for new line)'
          }
          aria-label="Message input"
        />
        <button className="chat-send-btn" type="submit" disabled={!canSend}>
          {sending ? 'Sending…' : 'Send'}
        </button>
      </div>

      <div className="chat-input-meta">
        <span>{disabled ? 'Read-only history' : 'Text messages only'}</span>
        <span className={overLimit ? 'is-over' : ''}>
          {text.length}/{MAX_MESSAGE_LENGTH}
        </span>
      </div>
    </form>
  );
}

import { FormEvent, useState } from 'react';
import type { Text } from '../lib/i18n';

export function NameForm({ t, onSave }: { t: Text; onSave: (name: string) => void }) {
  const [name, setName] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) onSave(name.trim());
  };
  return (
    <main className="welcome">
      <form onSubmit={submit}>
        <h1>{t.nameTitle}</h1>
        <label htmlFor="name">{t.nameLabel}</label>
        <input id="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={50} required autoFocus autoComplete="name" dir="auto" />
        <p className="quiet">{t.nameHelp}</p>
        <button className="primary" disabled={!name.trim()}>{t.nameButton}</button>
      </form>
    </main>
  );
}

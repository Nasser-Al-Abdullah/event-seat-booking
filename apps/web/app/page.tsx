'use client';

import { useEffect, useState } from 'react';
import { BookingScreen } from '../components/booking-screen';
import { NameForm } from '../components/name-form';
import { Lang, texts } from '../lib/i18n';

/** Chooses language and name (both remembered in this browser), then shows the booking screen. */
export default function Page() {
  const [ready, setReady] = useState(false);
  const [lang, setLang] = useState<Lang>('en');
  const [user, setUser] = useState('');

  useEffect(() => {
    setLang(localStorage.getItem('lang') === 'ar' ? 'ar' : 'en');
    setUser(localStorage.getItem('user') ?? '');
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    localStorage.setItem('lang', lang);
  }, [ready, lang]);

  if (!ready) return null; // the name and language are only known in the browser

  const t = texts[lang];
  const other = lang === 'en' ? 'ar' : 'en';
  const saveUser = (name: string) => {
    localStorage.setItem('user', name);
    setUser(name);
  };

  return (
    <>
      <div className="topbar">
        {user && (
          <span className="who">
            <bdi>{user}</bdi>
            <button className="link" onClick={() => saveUser('')}>{t.changeName}</button>
          </span>
        )}
        <button className="link language" lang={other} onClick={() => setLang(other)}>{t.otherLanguage}</button>
      </div>
      {/* key: another name is another person, so start from scratch */}
      {user ? <BookingScreen key={user} user={user} t={t} /> : <NameForm t={t} onSave={saveUser} />}
    </>
  );
}

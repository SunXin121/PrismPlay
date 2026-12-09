import React, { useEffect, useState } from 'react';
import { ArrowUp } from 'lucide-react';

interface BackToTopButtonProps {
  threshold?: number;
}

/** Canonical floating back-to-top button shared across infinite-scroll browse pages. */
export const BackToTopButton: React.FC<BackToTopButtonProps> = ({ threshold = 480 }) => {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      setVisible(window.scrollY > threshold);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [threshold]);

  if (!visible) return null;

  return (
    <button
      type="button"
      onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
      title="返回顶部"
      aria-label="返回顶部"
      className="fixed bottom-20 right-6 z-40 w-10 h-10 rounded-full bg-brand-600 hover:bg-brand-500 text-white shadow-xl shadow-brand-600/30 flex items-center justify-center transition-transform hover:scale-105"
    >
      <ArrowUp className="w-4 h-4" />
    </button>
  );
};

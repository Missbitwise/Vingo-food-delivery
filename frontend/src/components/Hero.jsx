import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FaArrowRight } from 'react-icons/fa';
import { DotLottieReact } from '@lottiefiles/dotlottie-react';
import './Hero.css';

const navigation = [
  { label: 'Home', href: '/' },
  { label: 'About Us', href: '/#about' },
  { label: 'Become a Partner', href: '/#partner' },
  { label: 'Become a Courier', href: '/#courier' },
  { label: 'Contact', href: '/#contact' },
];

export default function Hero() {
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updatePreference = () => setReducedMotion(preference.matches);
    preference.addEventListener('change', updatePreference);
    return () => preference.removeEventListener('change', updatePreference);
  }, []);

  return (
    <section className="vingo-hero" aria-labelledby="vingo-hero-title">
      <header className="vingo-hero__header">
        <Link className="vingo-hero__logo" to="/" aria-label="Vingo home">Vingo<span>.</span></Link>
        <button
          type="button"
          className="vingo-hero__menu-toggle"
          aria-label={menuOpen ? 'Close navigation' : 'Open navigation'}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span /><span /><span />
        </button>
        <nav className={`vingo-hero__nav${menuOpen ? ' is-open' : ''}`} aria-label="Main navigation">
          {navigation.map((item) => (
            <a key={item.label} href={item.href} onClick={() => setMenuOpen(false)}>{item.label}</a>
          ))}
          <button type="button" className="vingo-hero__nav-cta" onClick={() => navigate('/signup')}>Get Started</button>
        </nav>
      </header>

      <div className="vingo-hero__courier" aria-hidden="true">
        <DotLottieReact src="/animations/delivery-guy.lottie" loop autoplay={!reducedMotion} className="vingo-hero__animation" />
      </div>

      <div className="vingo-hero__copy" id="about">
        <h1 id="vingo-hero-title">Your Favorite<br />Food, On the<br />Way!</h1>
        <p>Discover great local restaurants, explore delicious food, and get your favorite meals delivered to your doorstep. Vingo brings customers, restaurants, and delivery partners together for a convenient food delivery experience.</p>
        <button type="button" className="vingo-hero__explore" onClick={() => navigate('/home')}>
          Explore More Food <FaArrowRight aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

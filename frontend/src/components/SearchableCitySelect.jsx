import { useMemo, useState } from 'react';

export default function SearchableCitySelect({ cities = [], value, onChange, label = 'Search supported cities' }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const filtered = useMemo(() => cities.filter((city) => city.toLocaleLowerCase('en-IN').includes(query.trim().toLocaleLowerCase('en-IN'))), [cities, query]);
  const select = (city) => { onChange(city); setQuery(''); setOpen(false); };
  return <div className="relative">
    <button type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => { setOpen(!open); setQuery(''); setActiveIndex(0); }} className="w-full rounded-xl border border-gray-200 bg-gray-50 p-3 text-left text-sm text-gray-700 focus:border-orange-500">{value || 'Choose a supported city'}</button>
    {open && <div className="absolute z-30 mt-1 w-full rounded-xl border border-gray-200 bg-white p-2 shadow-xl">
      <input autoFocus type="search" aria-label={label} value={query} onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }} onKeyDown={(event) => {
        if (event.key === 'ArrowDown') { event.preventDefault(); setActiveIndex((index) => Math.min(index + 1, filtered.length - 1)); }
        if (event.key === 'ArrowUp') { event.preventDefault(); setActiveIndex((index) => Math.max(index - 1, 0)); }
        if (event.key === 'Enter' && filtered[activeIndex]) { event.preventDefault(); select(filtered[activeIndex]); }
        if (event.key === 'Escape') setOpen(false);
      }} placeholder="Search city" className="w-full rounded-lg border px-3 py-2 text-sm outline-none focus:border-orange-400" />
      <div role="listbox" className="mt-1 max-h-56 overflow-y-auto">{filtered.map((city, index) => <button key={city} type="button" role="option" aria-selected={city === value} onMouseEnter={() => setActiveIndex(index)} onClick={() => select(city)} className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${index === activeIndex ? 'bg-orange-50 text-[#ff4d2d]' : 'text-gray-700 hover:bg-orange-50'}`}>{city}</button>)}
        {!filtered.length && <p className="px-3 py-2 text-sm text-gray-500">No matching supported city.</p>}
      </div>
    </div>}
  </div>;
}

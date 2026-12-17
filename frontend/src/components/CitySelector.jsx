import { useEffect, useMemo, useRef, useState } from "react";
import { FaChevronDown, FaLocationDot } from "react-icons/fa6";
import { useDispatch } from "react-redux";
import axios from "axios";
import { setSelectedCity } from "../redux/user.Slice";
import { serverUrl } from "../config";

function CitySelector({ currentCity }) {
  const dispatch = useDispatch();
  const rootRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cities, setCities] = useState([]);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    let active = true;
    axios.get(`${serverUrl}/api/v1/shops/cities`)
      .then(({ data }) => { if (active && Array.isArray(data)) setCities(data); })
      .catch((error) => console.error("Supported city list could not be loaded:", error));
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const closeOnOutsideClick = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, []);

  const filteredCities = useMemo(() => {
    const value = query.trim().toLocaleLowerCase("en-IN");
    return cities.filter((city) => city.toLocaleLowerCase("en-IN").includes(value));
  }, [cities, query]);

  const chooseCity = (city) => {
    const selected = city.trim();
    if (!selected) return;
    localStorage.setItem("vingo_selected_city", selected);
    dispatch(setSelectedCity(selected));
    setQuery("");
    setOpen(false);
  };

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        aria-expanded={open}
        aria-label="Choose delivery city"
        onClick={() => { setOpen((value) => !value); setQuery(""); }}
        className="flex items-center gap-2 border-l border-gray-300 pl-3 md:pl-5 text-gray-700 hover:text-[#ff4d2d] max-w-[130px] md:max-w-[190px]"
      >
        <FaLocationDot className="text-[#ff4d2d] shrink-0" size={17} />
        <span className="font-bold text-sm truncate">{currentCity && currentCity !== "Unknown Location" ? currentCity : "Choose city"}</span>
        <FaChevronDown size={10} className="shrink-0" />
      </button>

      {open && (
        <div className="absolute left-0 top-[calc(100%+14px)] z-[10001] w-[min(88vw,340px)] rounded-2xl border border-gray-100 bg-white p-3 shadow-2xl">
          <input
            autoFocus
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); setActiveIndex((index) => Math.min(index + 1, filteredCities.length - 1)); }
              if (event.key === "ArrowUp") { event.preventDefault(); setActiveIndex((index) => Math.max(index - 1, 0)); }
              if (event.key === "Enter" && filteredCities[activeIndex]) {
                event.preventDefault();
                chooseCity(filteredCities[activeIndex]);
              }
              if (event.key === "Escape") setOpen(false);
            }}
            placeholder="Search city"
            className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm outline-none focus:border-orange-400"
          />
          <div className="mt-2 max-h-72 overflow-y-auto">
            {filteredCities.map((city) => (
              <button
                key={city}
                type="button"
                onClick={() => chooseCity(city)}
                onMouseEnter={() => setActiveIndex(filteredCities.indexOf(city))}
                className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${filteredCities.indexOf(city) === activeIndex ? 'bg-orange-50 text-[#ff4d2d]' : 'text-gray-700 hover:bg-orange-50 hover:text-[#ff4d2d]'}`}
              >
                {city}
              </button>
            ))}
            {query.trim() && filteredCities.length === 0 && cities.length > 0 && (
              <p className="px-3 py-2 text-sm text-gray-500">No matching supported city.</p>
            )}
            {!query.trim() && cities.length === 0 && (
              <p className="px-3 py-2 text-sm text-gray-500">No supported cities are available yet.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default CitySelector;

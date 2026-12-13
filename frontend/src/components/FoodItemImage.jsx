import { useMemo, useState } from 'react';
import { FaUtensils } from 'react-icons/fa';
import { createFoodImageMap, resolveFoodImageSource } from '../utils/foodImageResolver.js';

const foodImageModules = import.meta.glob('../assets/food/*.{png,jpg,jpeg,webp}', {
  eager: true,
  import: 'default',
  query: '?url',
});

const foodImagesByName = createFoodImageMap(foodImageModules);

function FoodItemImage({ imageUrl = '', name = '', alt = name, className = '' }) {
  const [failedImageUrl, setFailedImageUrl] = useState('');
  const localImageUrl = useMemo(() => {
    return resolveFoodImageSource(imageUrl, name || alt, foodImagesByName, failedImageUrl);
  }, [imageUrl, name, alt, failedImageUrl]);

  if (!localImageUrl) {
    return (
      <div
        role="img"
        aria-label={alt ? `${alt} image unavailable` : 'Food image unavailable'}
        className={`flex items-center justify-center bg-orange-50 text-orange-300 ${className}`}
      >
        <FaUtensils aria-hidden="true" size={24} />
      </div>
    );
  }

  return (
    <img
      src={localImageUrl}
      alt={alt || name}
      loading="lazy"
      decoding="async"
      className={className}
      onError={() => setFailedImageUrl(localImageUrl)}
    />
  );
}

export default FoodItemImage;

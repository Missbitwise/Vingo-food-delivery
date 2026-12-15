import FoodItemImage from './FoodItemImage.jsx';

function CategoryCard({ data, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Explore ${data.category}`}
      className='w-[132px] h-[132px] md:w-[176px] md:h-[176px] rounded-2xl border border-orange-100 shrink-0 overflow-hidden bg-white shadow-sm hover:shadow-lg transition-shadow relative cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ff4d2d]'
    >
      <FoodItemImage imageUrl={data.image} name={data.imageName || data.category} alt="" className='w-full h-full object-cover transform hover:scale-105 transition-transform duration-300'/>
      <div className='absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-3 pb-3 pt-8 text-center text-sm font-bold text-white'>
        {data.category}
      </div>
    </button>
  )
}

export default CategoryCard

import mongoose from 'mongoose';

const itemSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true,
    },
    image: {
        type: String,
        // Food images resolve from the frontend's local dish-named assets.
        // Keep this optional so catalogue items do not need stale remote URLs.
        default: undefined,
    },
    shop: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Shop',
        required: true,
    },
    category: {
        type: String,
        enum: [
            "Snacks", "Main Course", "Desserts", "Pizza", "Burgers",
            "Sandwiches", "South Indian", "North Indian", "Chinese",
            "Fast Food", "Others"
        ],
        required: true,
    },
    price: {
        type: Number,
        min: 0,
        required: true,
    },
    isAvailable: {
        type: Boolean,
        default: true,
    },
    foodType: {
        type: String,
        enum: ['veg', 'non veg'],
        required: true,
    }
}, { timestamps: true });

itemSchema.index({ shop: 1, name: 1 }, { name: 'item_shop_name_lookup' });

const Item = mongoose.models.Item || mongoose.model("Item", itemSchema);
export default Item;

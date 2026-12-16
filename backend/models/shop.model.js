import required  from 'joi';
import mongoose from 'mongoose';

const shopSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true,
    },
    image :{
        type: String,
        required: true,
    },
    owner: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
    },
    city: {
        type: String,
        required: true,

    },
    state:{
        type: String,
        required: true,
    },
    address: {
        type: String,
        required: true,

    },
    verificationStatus: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
    verificationReason: { type: String, maxlength: 1000 },
    verificationReviewedAt: Date,
    verificationReviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },

    items: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Item',
    }]


},{ timestamps: true });

shopSchema.index(
    { city: 1, _id: 1 },
    { name: 'shop_city_lookup_ci', collation: { locale: 'en', strength: 2 } }
);

const Shop = mongoose.model("Shop", shopSchema);
export default Shop;

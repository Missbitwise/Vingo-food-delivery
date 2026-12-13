import mongoose from "mongoose";

const deliveryAssignmentSchema = new mongoose.Schema({
    order: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Order",
        required: true
    },
    shop: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Shop",
        required: true
    },
    shopOrderId: {
        type: mongoose.Schema.Types.ObjectId,
        required: true
    },
    broadcasted: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: "User"
    }],
    declinedRiders: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: "User"
    }],
    unresponsiveRiders: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: "User"
    }],
    assignedTo: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null
    },
    status: {
        type: String,
        enum: ["broadcasted", "assigned", "completed", "cancelled"],
        default: "broadcasted"
    },
    broadcastStatus: { type: String, enum: ["pending", "processing", "sent"], default: "pending", index: true },
    broadcastLeaseId: String,
    broadcastLeaseExpiresAt: Date,
    acceptanceExpiresAt: { type: Date, index: true },
    riderLastSeenAt: { type: Date, index: true },
    nextDispatchAt: { type: Date, default: Date.now, index: true },
    dispatchAttempts: { type: Number, min: 0, default: 0 },
    reassignmentCount: { type: Number, min: 0, default: 0 },
    location: {
        latitude: { type: Number, min: -90, max: 90 },
        longitude: { type: Number, min: -180, max: 180 },
        updatedAt: Date,
    },
    acceptedAt: Date,
    completedAt: Date
}, { timestamps: true });

deliveryAssignmentSchema.index(
    { order: 1, shopOrderId: 1 },
    { unique: true, name: "delivery_assignment_order_suborder_unique" }
);
deliveryAssignmentSchema.index({ status: 1, riderLastSeenAt: 1 }, { name: "delivery_assignment_stale_rider_recovery" });
deliveryAssignmentSchema.index(
    { status: 1, broadcastStatus: 1, nextDispatchAt: 1, acceptanceExpiresAt: 1 },
    { name: "delivery_assignment_dispatch_recovery" }
);

const DeliveryAssignment = mongoose.model("DeliveryAssignment", deliveryAssignmentSchema);
export default DeliveryAssignment;

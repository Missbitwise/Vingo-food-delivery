import User from "../models/user.model.js"; 
import logger from "../config/logger.js";

export const getCurrentUser = async (req, res) => {
    try {
        const userId = req.user?.id; 
        if (!userId) return res.status(401).json({ message: "No ID" });

        const user = await User.findById(userId).select("fullName email mobile role location currentLocation verificationStatus verificationReason deliveryProfile");
        if (!user) return res.status(404).json({ message: "User not found" });

        return res.status(200).json({ user }); 
    } catch (error) {
        logger.error("Current user lookup failed", { error });
        res.status(500).json({ message: "Could not retrieve the current user." });
    }
}

export const updateUserLocation = async (req, res) => {
    try {
        const { lat, lon } = req.body;
        const userId = req.user?.id; // Using your auth structure

        const user = await User.findByIdAndUpdate(userId, {
            location: {
                type: 'Point',
                coordinates: [lon, lat]
            }
        }, { returnDocument: 'after' }); // Return the updated user document.

        if (!user) {
            return res.status(400).json({ message: "user is not found" });
        }

        return res.status(200).json({ message: 'location updated' });
    } catch (error) {
        logger.error("User location update failed", { error });
        return res.status(500).json({ message: "Could not update the user's location." });
    }
};

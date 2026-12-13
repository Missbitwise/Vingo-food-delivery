import DeliveryAssignment from "../models/deliveryAssignment.model.js";

const isDuplicateKeyError = (error) => error?.code === 11000 || error?.code === "11000";

/**
 * Create one assignment for an order/suborder pair. If another request wins
 * the unique-index race, return that document unchanged.
 */
export const createOrGetDeliveryAssignment = async (
  fields,
  { AssignmentModel = DeliveryAssignment } = {}
) => {
  try {
    const assignment = new AssignmentModel(fields);
    await assignment.save();
    return { assignment, created: true };
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;

    const assignment = await AssignmentModel.findOne({
      order: fields.order,
      shopOrderId: fields.shopOrderId,
    });
    if (!assignment) throw error;

    return { assignment, created: false };
  }
};

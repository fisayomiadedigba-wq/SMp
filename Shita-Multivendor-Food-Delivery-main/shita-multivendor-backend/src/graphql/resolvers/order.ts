import { Order } from '../../models/Order';
import { Restaurant } from '../../models/Restaurant';
import { Food } from '../../models/Food';
import { User } from '../../models/User';
import { AuthContext, requireAuth } from '../../middleware/auth';
import { ValidationError, NotFoundError, AuthorizationError } from '../../utils/errors';
import { generateOrderId, generateRandomCode } from '../../utils/crypto';
import { PubSub } from 'graphql-subscriptions';

const pubsub = new PubSub();

export interface OrderItemInput {
  food: string;
  variation: string;
  addons: Array<{ _id: string; options: string[] }>;
  quantity: number;
  specialInstructions?: string;
}

export interface OrderInput {
  restaurant: string;
  items: OrderItemInput[];
  deliveryAddress: {
    label: string;
    deliveryAddress: string;
    details?: string;
    latitude: number;
    longitude: number;
  };
  paymentMethod: 'COD' | 'CARD' | 'PAYPAL' | 'STRIPE';
  orderAmount: number;
  deliveryCharges: number;
  tipping?: number;
  taxationAmount?: number;
  discount?: number;
  total: number;
}

export const orderResolvers = {
  Query: {
    myOrders: async (
      _: any,
      { page = 1, limit = 10 }: { page?: number; limit?: number },
      context: AuthContext
    ) => {
      requireAuth(context);

      const skip = (page - 1) * limit;

      const [orders, totalCount] = await Promise.all([
        Order.find({ user: context.user!.userId })
          .populate('restaurant')
          .populate('user')
          .populate('rider')
          .populate({
            path: 'items.food',
            model: 'Food',
          })
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit),
        Order.countDocuments({ user: context.user!.userId }),
      ]);

      return {
        orders,
        totalCount,
        currentPage: page,
        totalPages: Math.ceil(totalCount / limit),
      };
    },

    order: async (_: any, { id }: { id: string }, context: AuthContext) => {
      requireAuth(context);

      const order = await Order.findById(id)
        .populate('restaurant')
        .populate('user')
        .populate('rider')
        .populate({
          path: 'items.food',
          model: 'Food',
        });

      if (!order) {
        throw new NotFoundError('Order');
      }

      // Check if user has access to this order
      const restaurant = await Restaurant.findById(order.restaurant);
      if (
        context.user!.role !== 'ADMIN' &&
        order.user._id.toString() !== context.user!.userId &&
        restaurant && restaurant.owner.toString() !== context.user!.userId &&
        (!order.rider || order.rider._id.toString() !== context.user!.userId)
      ) {
        throw new AuthorizationError();
      }

      return order;
    },

    getActiveOrders: async (
      _: any,
      {
        restaurantId,
        page = 1,
        limit = 10,
        status,
      }: { restaurantId?: string; page?: number; limit?: number; status?: string },
      context: AuthContext
    ) => {
      requireAuth(context);

      const skip = (page - 1) * limit;

      const query: any = {
        orderStatus: { $nin: ['COMPLETED', 'CANCELLED'] },
      };

      if (restaurantId) {
        query.restaurant = restaurantId;
      }

      if (status) {
        query.orderStatus = status;
      }

      const [orders, totalCount] = await Promise.all([
        Order.find(query)
          .populate('restaurant')
          .populate('user')
          .populate('rider')
          .populate({
            path: 'items.food',
            model: 'Food',
          })
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit),
        Order.countDocuments(query),
      ]);

      return {
        orders,
        totalCount,
        currentPage: page,
        totalPages: Math.ceil(totalCount / limit),
      };
    },

    ordersByRestId: async (
      _: any,
      {
        restaurant,
        page = 1,
        limit = 10,
        status,
      }: { restaurant: string; page?: number; limit?: number; status?: string },
      context: AuthContext
    ) => {
      requireAuth(context);

      const skip = (page - 1) * limit;

      const query: any = { restaurant };
      if (status) {
        query.orderStatus = status;
      }

      const [orders, totalCount] = await Promise.all([
        Order.find(query)
          .populate('restaurant')
          .populate('user')
          .populate('rider')
          .populate({
            path: 'items.food',
            model: 'Food',
          })
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit),
        Order.countDocuments(query),
      ]);

      return {
        orders,
        totalCount,
        currentPage: page,
        totalPages: Math.ceil(totalCount / limit),
      };
    },
  },

  Mutation: {
    placeOrder: async (
      _: any,
      { orderInput }: { orderInput: OrderInput },
      context: AuthContext
    ) => {
      requireAuth(context);

      // Validate restaurant
      const restaurant = await Restaurant.findById(orderInput.restaurant);
      if (!restaurant || !restaurant.isActive || !restaurant.isAvailable) {
        throw new ValidationError('Restaurant is not available');
      }

      // Validate items
      for (const item of orderInput.items) {
        const food = await Food.findById(item.food);
        if (!food || !food.isActive || !food.isAvailable) {
          throw new ValidationError(`Food item ${item.food} is not available`);
        }
      }

      // Generate order ID
      const orderId = generateOrderId(restaurant.orderPrefix);

      // Generate 6-digit delivery code for buyer
      const deliveryCode = generateRandomCode(6);

      // Check if any items are edible
      let hasEdibleItems = false;
      for (const item of orderInput.items) {
        const food = await Food.findById(item.food);
        if (food && (food.isEdible || food.productCategory === 'FOOD')) {
          hasEdibleItems = true;
          break;
        }
      }

      // Create order
      const order: any = await Order.create({
        orderId,
        restaurant: orderInput.restaurant,
        user: context.user!.userId,
        items: orderInput.items as any,
        deliveryAddress: {
          label: orderInput.deliveryAddress.label,
          deliveryAddress: orderInput.deliveryAddress.deliveryAddress,
          details: orderInput.deliveryAddress.details,
          location: {
            latitude: orderInput.deliveryAddress.latitude,
            longitude: orderInput.deliveryAddress.longitude,
          },
        },
        orderAmount: orderInput.orderAmount,
        deliveryCharges: orderInput.deliveryCharges,
        tipping: orderInput.tipping || 0,
        taxationAmount: orderInput.taxationAmount || 0,
        discount: orderInput.discount || 0,
        total: orderInput.total,
        paymentMethod: orderInput.paymentMethod,
        orderStatus: 'PENDING',
        paymentStatus: orderInput.paymentMethod === 'COD' ? 'PENDING' : 'PAID',
        paidAmount: orderInput.paymentMethod === 'COD' ? 0 : orderInput.total,
        // New escrow and delivery code fields
        deliveryCode,
        escrowStatus: 'HELD',
        refundEligible: !hasEdibleItems,
        refundPercentage: 90,
        isEdible: hasEdibleItems,
      });

      // Populate order
      const populatedOrder = await Order.findById(order._id)
        .populate('restaurant')
        .populate('user')
        .populate({
          path: 'items.food',
          model: 'Food',
        });

      // Publish order event
      pubsub.publish('ORDER_PLACED_' + orderInput.restaurant, {
        subscribePlaceOrder: populatedOrder,
      });

      return populatedOrder;
    },

    updateOrderStatus: async (
      _: any,
      { id, status, reason }: { id: string; status: string; reason?: string },
      context: AuthContext
    ) => {
      requireAuth(context);

      const order = await Order.findById(id);
      if (!order) {
        throw new NotFoundError('Order');
      }

      // Update status and relevant timestamps
      order.orderStatus = status as any;
      if (reason) order.reason = reason;

      const now = new Date();
      if (status === 'ACCEPTED') order.acceptedAt = now;
      if (status === 'PICKED') order.pickedAt = now;
      if (status === 'DELIVERED') order.deliveredAt = now;
      if (status === 'COMPLETED') order.completedAt = now;
      if (status === 'CANCELLED') order.cancelledAt = now;

      await order.save();

      const populatedOrder = await Order.findById(order._id)
        .populate('restaurant')
        .populate('user')
        .populate('rider')
        .populate({
          path: 'items.food',
          model: 'Food',
        });

      // Publish status change event
      pubsub.publish('ORDER_STATUS_' + id, {
        subscriptionOrder: populatedOrder,
      });

      return populatedOrder;
    },

    assignRider: async (
      _: any,
      { orderId, riderId }: { orderId: string; riderId: string },
      context: AuthContext
    ) => {
      requireAuth(context);

      const order = await Order.findById(orderId);
      if (!order) {
        throw new NotFoundError('Order');
      }

      const rider = await User.findById(riderId);
      if (!rider || rider.role !== 'RIDER') {
        throw new ValidationError('Invalid rider');
      }

      order.rider = rider._id as any;
      order.orderStatus = 'ASSIGNED';
      order.riderAssignedAt = new Date();
      await order.save();

      const populatedOrder = await Order.findById(order._id)
        .populate('restaurant')
        .populate('user')
        .populate('rider')
        .populate({
          path: 'items.food',
          model: 'Food',
        });

      // Publish status change event
      pubsub.publish('ORDER_STATUS_' + orderId, {
        subscriptionOrder: populatedOrder,
      });

      return populatedOrder;
    },

    cancelOrder: async (
      _: any,
      { id, reason }: { id: string; reason: string },
      context: AuthContext
    ) => {
      requireAuth(context);

      const order = await Order.findById(id);
      if (!order) {
        throw new NotFoundError('Order');
      }

      // Check if user can cancel
      if (
        context.user!.role !== 'ADMIN' &&
        order.user.toString() !== context.user!.userId
      ) {
        throw new AuthorizationError();
      }

      order.orderStatus = 'CANCELLED';
      order.reason = reason;
      order.cancelledAt = new Date();
      await order.save();

      const populatedOrder = await Order.findById(order._id)
        .populate('restaurant')
        .populate('user')
        .populate('rider')
        .populate({
          path: 'items.food',
          model: 'Food',
        });

      // Publish status change event
      pubsub.publish('ORDER_STATUS_' + id, {
        subscriptionOrder: populatedOrder,
      });

      return populatedOrder;
    },

    reviewOrder: async (
      _: any,
      { id, rating, description }: { id: string; rating: number; description?: string },
      context: AuthContext
    ) => {
      requireAuth(context);

      const order = await Order.findById(id);
      if (!order) {
        throw new NotFoundError('Order');
      }

      // Check if user is the order owner
      if (order.user.toString() !== context.user!.userId) {
        throw new AuthorizationError();
      }

      // Check if order is completed
      if (order.orderStatus !== 'COMPLETED' && order.orderStatus !== 'DELIVERED') {
        throw new ValidationError('Order must be completed before review');
      }

      // Check if already reviewed
      if (order.isReviewed) {
        throw new ValidationError('Order already reviewed');
      }

      // Add review
      order.review = {
        rating,
        description: description || '',
        createdAt: new Date(),
      };
      order.isReviewed = true;
      await order.save();

      // Update restaurant rating
      const restaurant = await Restaurant.findById(order.restaurant);
      if (restaurant) {
        restaurant.reviewSum += rating;
        restaurant.reviewCount += 1;
        restaurant.rating = restaurant.reviewSum / restaurant.reviewCount;
        await restaurant.save();
      }

      return await Order.findById(order._id)
        .populate('restaurant')
        .populate('user')
        .populate('rider')
        .populate({
          path: 'items.food',
          model: 'Food',
        });
    },

    // New mutation: Seller enters delivery code from buyer
    verifyDeliveryCode: async (
      _: any,
      { orderId, code }: { orderId: string; code: string },
      context: AuthContext
    ) => {
      requireAuth(context);

      const order = await Order.findById(orderId)
        .populate('restaurant')
        .populate('user')
        .populate({
          path: 'items.food',
          model: 'Food',
        });

      if (!order) {
        throw new NotFoundError('Order');
      }

      // Check if user is the restaurant owner
      const restaurant = await Restaurant.findById(order.restaurant);
      if (!restaurant || restaurant.owner.toString() !== context.user!.userId) {
        throw new AuthorizationError('Only restaurant owner can verify delivery');
      }

      // Check if code matches
      if (order.deliveryCode !== code) {
        throw new ValidationError('Invalid delivery code');
      }

      // Check if already verified
      if (order.deliveryCodeEnteredAt) {
        throw new ValidationError('Delivery already verified');
      }

      // Verify delivery
      order.deliveryCodeEnteredAt = new Date();
      order.orderStatus = 'DELIVERED';
      order.deliveredAt = new Date();

      // Set dispute window to 24 hours from now
      const disputeWindow = new Date();
      disputeWindow.setHours(disputeWindow.getHours() + 24);
      order.disputeWindowEndsAt = disputeWindow;

      // Check if order contains edible items
      const hasEdibleItems = order.items.some((item: any) => {
        const food = item.food as any;
        return food.isEdible || food.productCategory === 'FOOD';
      });
      order.isEdible = hasEdibleItems;

      // If edible, set refundEligible to false
      if (hasEdibleItems) {
        order.refundEligible = false;
      }

      await order.save();

      // Publish status change
      pubsub.publish('ORDER_STATUS_' + orderId, {
        subscriptionOrder: order,
      });

      return order;
    },

    // New mutation: Buyer raises a dispute
    raiseDispute: async (
      _: any,
      { orderId, reason }: { orderId: string; reason: string },
      context: AuthContext
    ) => {
      requireAuth(context);

      const order = await Order.findById(orderId);
      if (!order) {
        throw new NotFoundError('Order');
      }

      // Check if user is the buyer
      if (order.user.toString() !== context.user!.userId) {
        throw new AuthorizationError('Only buyer can raise dispute');
      }

      // Check if order is delivered
      if (order.orderStatus !== 'DELIVERED') {
        throw new ValidationError('Order must be delivered before raising dispute');
      }

      // Check if dispute window is still open (24 hours)
      if (order.disputeWindowEndsAt && new Date() > order.disputeWindowEndsAt) {
        throw new ValidationError('Dispute window has closed (24 hours after delivery)');
      }

      // Check if dispute already raised
      if (order.disputeStatus === 'OPEN') {
        throw new ValidationError('Dispute already raised');
      }

      // Raise dispute
      order.disputeStatus = 'OPEN';
      order.disputeRaisedAt = new Date();
      order.disputeReason = reason;

      await order.save();

      const populatedOrder = await Order.findById(order._id)
        .populate('restaurant')
        .populate('user')
        .populate('rider')
        .populate({
          path: 'items.food',
          model: 'Food',
        });

      return populatedOrder;
    },

    // New mutation: Admin resolves dispute
    resolveDispute: async (
      _: any,
      { orderId, action }: { orderId: string; action: 'REFUND' | 'RELEASE' },
      context: AuthContext
    ) => {
      requireAuth(context);

      // Only admin can resolve disputes
      if (context.user!.role !== 'ADMIN') {
        throw new AuthorizationError('Only admin can resolve disputes');
      }

      const order = await Order.findById(orderId);
      if (!order) {
        throw new NotFoundError('Order');
      }

      // Check if dispute is open
      if (order.disputeStatus !== 'OPEN') {
        throw new ValidationError('No open dispute to resolve');
      }

      if (action === 'REFUND') {
        // Check if refund is eligible
        if (!order.refundEligible) {
          throw new ValidationError('This order is not eligible for refund (edible items or time expired)');
        }

        // Process refund (90%)
        order.escrowStatus = 'REFUNDED';
        order.paymentStatus = 'REFUNDED';
        order.disputeStatus = 'RESOLVED';
        order.disputeResolvedAt = new Date();
        // Note: Actual refund processing would happen via payment gateway (Stripe/PayPal)
      } else if (action === 'RELEASE') {
        // Release payment to seller
        order.escrowStatus = 'RELEASED';
        order.disputeStatus = 'RESOLVED';
        order.disputeResolvedAt = new Date();
        order.orderStatus = 'COMPLETED';
        order.completedAt = new Date();
      }

      await order.save();

      const populatedOrder = await Order.findById(order._id)
        .populate('restaurant')
        .populate('user')
        .populate('rider')
        .populate({
          path: 'items.food',
          model: 'Food',
        });

      // Publish status change
      pubsub.publish('ORDER_STATUS_' + orderId, {
        subscriptionOrder: populatedOrder,
      });

      return populatedOrder;
    },

    // New mutation: Auto-release payment after dispute window (can be called by cron job)
    releaseEscrowPayment: async (
      _: any,
      { orderId }: { orderId: string },
      context: AuthContext
    ) => {
      requireAuth(context);

      // Only admin or system can release
      if (context.user!.role !== 'ADMIN') {
        throw new AuthorizationError('Only admin can release escrow payments');
      }

      const order = await Order.findById(orderId);
      if (!order) {
        throw new NotFoundError('Order');
      }

      // Check if payment is still held
      if (order.escrowStatus !== 'HELD') {
        throw new ValidationError('Payment is not in escrow');
      }

      // Check if dispute window has passed
      if (order.disputeWindowEndsAt && new Date() < order.disputeWindowEndsAt) {
        throw new ValidationError('Dispute window is still open');
      }

      // Check if there's an open dispute
      if (order.disputeStatus === 'OPEN') {
        throw new ValidationError('Cannot release payment with open dispute');
      }

      // Release payment
      order.escrowStatus = 'RELEASED';
      order.orderStatus = 'COMPLETED';
      order.completedAt = new Date();

      await order.save();

      const populatedOrder = await Order.findById(order._id)
        .populate('restaurant')
        .populate('user')
        .populate('rider')
        .populate({
          path: 'items.food',
          model: 'Food',
        });

      // Publish status change
      pubsub.publish('ORDER_STATUS_' + orderId, {
        subscriptionOrder: populatedOrder,
      });

      return populatedOrder;
    },
  },

  Subscription: {
    subscribePlaceOrder: {
      subscribe: (_: any, { restaurant }: { restaurant: string }) => {
        return pubsub.asyncIterableIterator(['ORDER_PLACED_' + restaurant]);
      },
    },
    subscriptionOrder: {
      subscribe: (_: any, { id }: { id: string }) => {
        return pubsub.asyncIterableIterator(['ORDER_STATUS_' + id]);
      },
    },
  },
};

export { pubsub };

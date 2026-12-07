import { Ad } from '../../models/Ad';
import { Restaurant } from '../../models/Restaurant';
import { AuthContext, requireAuth } from '../../middleware/auth';
import { ValidationError, NotFoundError, AuthorizationError } from '../../utils/errors';

export interface AdInput {
  title: string;
  description: string;
  store: string;
  mediaUrl: string;
  mediaType: 'IMAGE' | 'VIDEO';
  adDuration: '24_HOURS' | '3_DAYS' | '7_DAYS';
}

export const adResolvers = {
  Query: {
    myAds: async (
      _: any,
      { page = 1, limit = 10, status }: { page?: number; limit?: number; status?: string },
      context: AuthContext
    ) => {
      requireAuth(context);

      const skip = (page - 1) * limit;

      const query: any = { submittedBy: context.user!.userId };
      if (status) {
        query.status = status;
      }

      const [ads, totalCount] = await Promise.all([
        Ad.find(query)
          .populate('store')
          .populate('submittedBy')
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit),
        Ad.countDocuments(query),
      ]);

      return {
        ads,
        totalCount,
        currentPage: page,
        totalPages: Math.ceil(totalCount / limit),
      };
    },

    pendingAds: async (
      _: any,
      { page = 1, limit = 10 }: { page?: number; limit?: number },
      context: AuthContext
    ) => {
      requireAuth(context);

      // Only admin can view pending ads
      if (context.user!.role !== 'ADMIN') {
        throw new AuthorizationError('Only admin can view pending ads');
      }

      const skip = (page - 1) * limit;

      const [ads, totalCount] = await Promise.all([
        Ad.find({ status: 'PENDING' })
          .populate('store')
          .populate('submittedBy')
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit),
        Ad.countDocuments({ status: 'PENDING' }),
      ]);

      return {
        ads,
        totalCount,
        currentPage: page,
        totalPages: Math.ceil(totalCount / limit),
      };
    },

    activeAds: async (_: any, _context: any) => {
      // Public query - no auth required
      const ads = await Ad.find({
        status: 'ACTIVE',
        isActive: true,
        startDate: { $lte: new Date() },
        endDate: { $gte: new Date() },
      })
        .populate('store')
        .sort({ impressions: 1 }); // Show less viewed ads first

      return ads;
    },

    ad: async (_: any, { id }: { id: string }, context: AuthContext) => {
      requireAuth(context);

      const ad = await Ad.findById(id)
        .populate('store')
        .populate('submittedBy');

      if (!ad) {
        throw new NotFoundError('Ad');
      }

      // Check if user has access to this ad
      if (
        context.user!.role !== 'ADMIN' &&
        ad.submittedBy._id.toString() !== context.user!.userId
      ) {
        throw new AuthorizationError();
      }

      return ad;
    },
  },

  Mutation: {
    submitAd: async (
      _: any,
      { adInput }: { adInput: AdInput },
      context: AuthContext
    ) => {
      requireAuth(context);

      // Validate store ownership
      const store = await Restaurant.findById(adInput.store);
      if (!store || store.owner.toString() !== context.user!.userId) {
        throw new AuthorizationError('You can only submit ads for your own store');
      }

      // Calculate price based on duration
      const prices: Record<string, number> = {
        '24_HOURS': 15000,
        '3_DAYS': 30000,
        '7_DAYS': 50000,
      };

      const adPrice = prices[adInput.adDuration];

      // Create ad
      const ad = await Ad.create({
        title: adInput.title,
        description: adInput.description,
        store: adInput.store,
        submittedBy: context.user!.userId,
        mediaUrl: adInput.mediaUrl,
        mediaType: adInput.mediaType,
        adDuration: adInput.adDuration,
        adPrice,
        status: 'PENDING',
        isActive: false,
      });

      const populatedAd = await Ad.findById(ad._id)
        .populate('store')
        .populate('submittedBy');

      return populatedAd;
    },

    approveAd: async (
      _: any,
      { id, bannerUrl }: { id: string; bannerUrl?: string },
      context: AuthContext
    ) => {
      requireAuth(context);

      // Only admin can approve ads
      if (context.user!.role !== 'ADMIN') {
        throw new AuthorizationError('Only admin can approve ads');
      }

      const ad = await Ad.findById(id);
      if (!ad) {
        throw new NotFoundError('Ad');
      }

      if (ad.status !== 'PENDING') {
        throw new ValidationError('Ad is not pending approval');
      }

      // Calculate end date based on duration
      const startDate = new Date();
      const endDate = new Date(startDate);

      switch (ad.adDuration) {
        case '24_HOURS':
          endDate.setHours(endDate.getHours() + 24);
          break;
        case '3_DAYS':
          endDate.setDate(endDate.getDate() + 3);
          break;
        case '7_DAYS':
          endDate.setDate(endDate.getDate() + 7);
          break;
      }

      ad.status = 'ACTIVE';
      ad.startDate = startDate;
      ad.endDate = endDate;
      ad.isActive = true;
      if (bannerUrl) {
        ad.bannerUrl = bannerUrl;
      }

      await ad.save();

      const populatedAd = await Ad.findById(ad._id)
        .populate('store')
        .populate('submittedBy');

      return populatedAd;
    },

    rejectAd: async (
      _: any,
      { id, reason }: { id: string; reason: string },
      context: AuthContext
    ) => {
      requireAuth(context);

      // Only admin can reject ads
      if (context.user!.role !== 'ADMIN') {
        throw new AuthorizationError('Only admin can reject ads');
      }

      const ad = await Ad.findById(id);
      if (!ad) {
        throw new NotFoundError('Ad');
      }

      if (ad.status !== 'PENDING') {
        throw new ValidationError('Ad is not pending approval');
      }

      ad.status = 'REJECTED';
      ad.rejectionReason = reason;
      ad.isActive = false;

      await ad.save();

      const populatedAd = await Ad.findById(ad._id)
        .populate('store')
        .populate('submittedBy');

      return populatedAd;
    },

    trackAdImpression: async (_: any, { id }: { id: string }) => {
      const ad = await Ad.findById(id);
      if (!ad) {
        throw new NotFoundError('Ad');
      }

      ad.impressions += 1;
      await ad.save();

      return ad;
    },

    trackAdClick: async (_: any, { id }: { id: string }) => {
      const ad = await Ad.findById(id);
      if (!ad) {
        throw new NotFoundError('Ad');
      }

      ad.clicks += 1;
      await ad.save();

      return ad;
    },

    cancelAd: async (_: any, { id }: { id: string }, context: AuthContext) => {
      requireAuth(context);

      const ad = await Ad.findById(id);
      if (!ad) {
        throw new NotFoundError('Ad');
      }

      // Check if user owns this ad
      if (ad.submittedBy.toString() !== context.user!.userId) {
        throw new AuthorizationError('You can only cancel your own ads');
      }

      // Can only cancel pending ads
      if (ad.status !== 'PENDING') {
        throw new ValidationError('Can only cancel pending ads');
      }

      ad.status = 'CANCELLED';
      await ad.save();

      const populatedAd = await Ad.findById(ad._id)
        .populate('store')
        .populate('submittedBy');

      return populatedAd;
    },
  },
};

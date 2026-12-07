import mongoose, { Document, Schema } from 'mongoose';

export interface IAd extends Document {
  title: string;
  description: string;
  store: mongoose.Types.ObjectId;
  submittedBy: mongoose.Types.ObjectId;
  mediaUrl: string;
  mediaType: 'IMAGE' | 'VIDEO';
  adDuration: '24_HOURS' | '3_DAYS' | '7_DAYS';
  adPrice: number;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
  startDate?: Date;
  endDate?: Date;
  rejectionReason?: string;
  bannerUrl?: string; // Admin uploads the final banner
  isActive: boolean;
  impressions: number;
  clicks: number;
  createdAt: Date;
  updatedAt: Date;
}

const adSchema = new Schema<IAd>(
  {
    title: {
      type: String,
      required: [true, 'Ad title is required'],
      trim: true,
    },
    description: {
      type: String,
      required: [true, 'Ad description is required'],
      trim: true,
    },
    store: {
      type: Schema.Types.ObjectId,
      ref: 'Restaurant',
      required: true,
    },
    submittedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    mediaUrl: {
      type: String,
      required: [true, 'Media URL is required'],
    },
    mediaType: {
      type: String,
      enum: ['IMAGE', 'VIDEO'],
      required: true,
    },
    adDuration: {
      type: String,
      enum: ['24_HOURS', '3_DAYS', '7_DAYS'],
      required: true,
    },
    adPrice: {
      type: Number,
      required: true,
      min: 0,
    },
    status: {
      type: String,
      enum: ['PENDING', 'APPROVED', 'REJECTED', 'ACTIVE', 'COMPLETED', 'CANCELLED'],
      default: 'PENDING',
    },
    startDate: {
      type: Date,
      default: null,
    },
    endDate: {
      type: Date,
      default: null,
    },
    rejectionReason: {
      type: String,
      default: null,
    },
    bannerUrl: {
      type: String,
      default: null,
    },
    isActive: {
      type: Boolean,
      default: false,
    },
    impressions: {
      type: Number,
      default: 0,
      min: 0,
    },
    clicks: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Indexes
adSchema.index({ store: 1 });
adSchema.index({ submittedBy: 1 });
adSchema.index({ status: 1 });
adSchema.index({ isActive: 1 });
adSchema.index({ startDate: 1, endDate: 1 });

export const Ad = mongoose.model<IAd>('Ad', adSchema);

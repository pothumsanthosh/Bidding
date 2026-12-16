/**
 * Firebase Cloud Functions entry point mirroring @auction-hub/shared server-authoritative auction engine.
 * Deployable to Firebase when paired with a live Firebase project configuration.
 */
import {
  ELECTRONIC_AUCTION_CONFIG,
  rankBids,
  resolveAnswerAttempt,
  validateBid,
  type BidValidationInput,
} from '@auction-hub/shared';

export const auctionHubSharedEngine = {
  ELECTRONIC_AUCTION_CONFIG,
  validateBid: (input: BidValidationInput) => validateBid(input),
  rankBids,
  resolveAnswerAttempt,
};

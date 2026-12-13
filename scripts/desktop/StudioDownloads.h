#import <Foundation/Foundation.h>

// Blob downloads come from Studio. The offline HTML checker has a separate, exact route and fixed name.
static inline NSString *AMCBlobFilename(NSString *suggestedName) {
  if (!suggestedName || suggestedName.length > 180) return nil;
  NSPredicate *plain = [NSPredicate predicateWithFormat:@"SELF MATCHES %@", @"[A-Za-z0-9][A-Za-z0-9_. +()-]*[.](json|csv|txt|pdf|md|zip|jsonl|yaml|yml)"];
  return [plain evaluateWithObject:suggestedName] ? suggestedName : nil;
}

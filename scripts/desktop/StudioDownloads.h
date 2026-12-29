#import <Foundation/Foundation.h>

// Letters of every language, as the page writes them. No path, no hidden file, no mark that turns the writing around.
// Blob downloads come from Studio. The offline HTML checker has a separate, exact route and fixed name.
static inline NSString *AMCBlobFilename(NSString *suggestedName) {
  if (!suggestedName || suggestedName.length > 180) return nil;
  NSPredicate *plain = [NSPredicate predicateWithFormat:@"SELF MATCHES %@",
    @"[\\p{L}\\p{N}_-][\\p{L}\\p{M}\\p{N}_. +()-]*[.](json|csv|txt|pdf|md|docx|zip|jsonl|yaml|yml|amcaudit)"];
  return [plain evaluateWithObject:suggestedName] ? suggestedName : nil;
}

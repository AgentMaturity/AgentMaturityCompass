// The quick question without macOS: the key, the page and the preferences are stand-ins. No key is taken and no panel is shown.
#define main AMCDesktopEntry
#import "../../../scripts/desktop/StudioApp.m"
#undef main
#undef NDEBUG
#include <assert.h>

@interface Page : NSObject
@property (copy) NSURL *URL;
@property BOOL hidden;
@property double pageZoom;
@property (strong) id status, put; // what the functions of menu.js answer
@property (strong) NSMutableArray<NSString *> *asked, *words;
@end
@implementation Page
- (void)loadRequest:(NSURLRequest *)request { [self.asked addObject:request.URL.absoluteString]; self.URL = request.URL; }
- (void)callAsyncJavaScript:(NSString *)script arguments:(NSDictionary *)arguments inFrame:(id)frame inContentWorld:(WKContentWorld *)world completionHandler:(void (^)(id, NSError *))done {
  if ([script containsString:@"desktopMenu("]) { done(self.status, nil); return; }
  assert([script hasSuffix:@"return desktopFill(expected,words);"] && ![script containsString:arguments[@"words"]]); // the words never become a part of the script
  [self.words addObject:arguments[@"words"]];
  done(self.put, nil);
}
@end
@interface Choices : NSObject
@property (strong) NSMutableDictionary *kept;
@end
@implementation Choices
- (NSString *)stringForKey:(NSString *)key { return self.kept[key]; }
- (void)setObject:(id)value forKey:(NSString *)key { self.kept[key] = value; }
- (NSInteger)integerForKey:(NSString *)key { return 0; }
- (BOOL)boolForKey:(NSString *)key { return NO; }
@end
@interface StatusPicture : NSObject
@property BOOL visible;
@property (strong) id menu, title, accessibilityLabel;
@end
@implementation StatusPicture
- (id)button { return self; }
@end
@interface TestApp : AMCStudioDelegate
@property (strong) Choices *store;
@property (strong) NSMutableArray<NSString *> *told;
@property UInt32 held, taken; // the key that AMC holds, and one that another program has
@end
@implementation TestApp
- (NSUserDefaults *)choices { return (id)self.store; }
- (SMAppService *)loginItem { return nil; }
- (BOOL)takeKey:(UInt32)modifiers { if (modifiers == self.taken) return NO; self.held = modifiers; return YES; }
- (void)giveKeyBack { self.held = 0; }
- (void)tell:(NSString *)message detail:(NSString *)detail { [self.told addObject:detail]; }
- (void)openAMC:(id)sender {}
- (void)runLauncher:(NSString *)mode onLine:(void (^)(NSString *, NSString *))onLine done:(void (^)(int))done {}
@end

int main(void) {
  @autoreleasepool {
    // The words that a person sees are all the words there are.
    assert([AMCCleanWords(@"  one\r\ntwo\rthree\u2028four\t5 \n") isEqual:@"one\ntwo\nthree\nfour\t5"]);
    assert([AMCCleanWords(@"a\u202Eb\u2066c\u200Bd\uFEFFe\U000E0041f\ag\302\233h") isEqual:@"abcdefgh"]);
    assert([AMCCleanWords(@"\U0001F468\u200D\U0001F469 \u0646\u0645\u06CC\u200C\u062E") isEqual:@"\U0001F468\u200D\U0001F469 \u0646\u0645\u06CC\u200C\u062E"]); // these need their joiners
    // Each sign that nobody sees goes, wherever it stands. A picture made of several, a key, Hindi and Persian stay as they were.
    for (NSNumber *sign in @[@0xAD, @0x34F, @0x61C, @0x115F, @0x1160, @0x17B4, @0x180B, @0x180E, @0x200B, @0x200C, @0x200D, @0x200E, @0x200F, @0x202E, @0x2060, @0x2066, @0x3164, @0xFE00, @0xFE0E, @0xFE0F, @0xFEFF, @0xFFA0, @0xFFF9, @0xE0100]) {
      uint32_t code = sign.unsignedIntValue;
      NSString *one = [[NSString alloc] initWithBytes:&code length:4 encoding:NSUTF32LittleEndianStringEncoding];
      NSString *left = AMCCleanWords([NSString stringWithFormat:@"a%@b %@1%@ \u4E2D%@\u6587 \U0001F600%@%@", one, one, one, one, one, one]);
      if (![[left stringByReplacingOccurrencesOfString:@"\U0001F600\uFE0F" withString:@"\U0001F600"] isEqual:@"ab 1 \u4E2D\u6587 \U0001F600"]) fprintf(stderr, "U+%04X stays\n", code), abort();
    }
    assert([AMCCleanWords(@"a\uFE0F\u200D\u2764") isEqual:@"a\u2764"]);
    for (NSString *whole in @[@"\U0001F469\U0001F3FD\u200D\U0001F4BB \u2764\uFE0F\u200D\U0001F525 1\uFE0F\u20E3", @"\u0915\u094D\u200D\u0937 \u0646\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645"])
      assert([AMCCleanWords(whole) isEqual:whole]);
    assert(!AMCCleanWords(nil).length && !AMCCleanWords(@" \n\u200B").length);
    NSString *full = [@"" stringByPaddingToLength:5000 withString:@"word " startingAtIndex:0];
    assert(AMCFitsQuestion(full) && !AMCFitsQuestion([full stringByAppendingString:@"!"]));
    assert(AMCKeyModifiers(@"option-space") == optionKey && AMCKeyModifiers(@"control-option-space") == (controlKey | optionKey) && AMCKeyModifiers(@"shift-option-space") == (shiftKey | optionKey));
    assert(!AMCKeyModifiers(nil) && !AMCKeyModifiers(@"off") && !AMCKeyModifiers(@"space"));

    [NSApplication sharedApplication];
    TestApp *app = [TestApp new];
    app.store = [Choices new];
    app.store.kept = [NSMutableDictionary dictionary];
    app.told = [NSMutableArray array];
    Page *page = [Page new];
    page.asked = [NSMutableArray array];
    page.words = [NSMutableArray array];
    page.URL = [NSURL URLWithString:@"http://127.0.0.1:3232/console/home"];
    page.status = @{@"working": @0};
    page.put = @YES;
    app.webView = (id)page;
    app.statusItem = (id)[StatusPicture new];
    app.heading = [NSTextField labelWithString:@"Starting AMC"];
    app.menuScript = @"// menu.js\n";
    app.overlay = (id)[AMCStartPanel new];
    app.overlay.hidden = YES;
    app.mode = @"workspace";
    app.studioURL = @"http://127.0.0.1:3232/console/";

    // The key: none at first, and a taken one changes nothing.
    __block NSString *problem;
    void (^choose)(NSString *) = ^(NSString *key) { problem = nil; [app choose:key for:AMCQuickKeyChoice done:^(NSString *why) { problem = why; }]; };
    [app startQuickAsk];
    assert(!app.held && [[app chosen:AMCQuickKeyChoice] isEqual:@"off"]);
    choose(@"control-option-space");
    assert(!problem && app.held == (controlKey | optionKey) && [[app chosen:AMCQuickKeyChoice] isEqual:@"control-option-space"]);
    app.taken = optionKey;
    choose(@"option-space");
    assert([problem isEqual:@"Another program uses this key. Choose another one."]);
    assert(app.held == (controlKey | optionKey) && [app.store.kept[AMCQuickKeyChoice] isEqual:@"control-option-space"]);
    choose(@"off");
    assert(!problem && !app.held);
    // At the next start another program has the kept key: the menu shows that AMC has none.
    app.store.kept[AMCQuickKeyChoice] = @"option-space";
    [app startQuickAsk];
    assert(!app.held && [[app chosen:AMCQuickKeyChoice] isEqual:@"off"]);

    // A question opens a new chat first and then goes into its field.
    [app buildQuickPanel];
    assert([app control:AMCQuickField textView:(id)NSNull.null doCommandBySelector:@selector(cancelOperation:)] && ![app control:AMCQuickField textView:(id)NSNull.null doCommandBySelector:@selector(insertTab:)]);
    AMCQuickField.stringValue = @"When does the clinic open?";
    [app takeQuestion:AMCQuickField];
    assert([page.asked isEqual:@[@"http://127.0.0.1:3232/console/chat?chat=new"]] && !page.words.count);
    [app refreshStatus]; // as after every page that opened
    assert([page.words isEqual:@[@"When does the clinic open?"]] && !AMCQuickField.stringValue.length && !app.told.count);
    [app refreshStatus];
    assert(page.words.count == 1); // once

    // Marked text comes the same way, and half a question in the small field stays.
    AMCQuickField.stringValue = @"Half a ques";
    [app putIntoNewChat:@"marked before"];
    [app refreshStatus];
    [app refreshStatus];
    assert([page.words.lastObject isEqual:@"marked before"] && [AMCQuickField.stringValue isEqual:@"Half a ques"]);
    AMCQuickField.stringValue = @"";
    // A page without a field gives the words back to the person.
    NSPasteboard *board = [NSPasteboard pasteboardWithUniqueName];
    [board setString:@"marked \"); alert(1); (\"" forType:NSPasteboardTypeString];
    [app askAMC:board userData:nil error:NULL];
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.05]];
    [board releaseGlobally];
    page.put = @NO;
    [app refreshStatus];
    assert([page.words.lastObject isEqual:@"marked \"); alert(1); (\""] && app.told.count == 1);

    // Before somebody is signed in the words wait. Another page that is asked for afterwards takes their place.
    page.status = nil;
    [app putIntoNewChat:@"early"];
    NSUInteger pages = page.asked.count;
    [app goTo:@"approvals"];
    page.status = @{@"working": @0};
    [app refreshStatus];
    [app refreshStatus];
    assert(page.asked.count == pages + 1 && [page.asked.lastObject hasSuffix:@"/approvals"] && ![page.words containsObject:@"early"]);

    // Words that wait do not go to another person or into another folder.
    for (int person = 0; person < 2; person++) {
      page.status = @{@"working": @0, @"who": @"one"};
      [app refreshStatus];
      page.status = nil;
      [app putIntoNewChat:@"for one"];
      AMCFileToCheck = [NSURL fileURLWithPath:@"/one.amcaudit"];
      if (person) page.status = @{@"working": @0, @"who": @"two"};
      else {
        [app leaveFor:nil info:@{}];
        app.mode = @"workspace";
        app.studioURL = @"http://127.0.0.1:3232/console/";
        app.busy = NO;
        app.overlay.hidden = YES;
        page.status = @{@"working": @0};
      }
      pages = page.asked.count;
      [app refreshStatus];
      [app refreshStatus];
      assert(page.asked.count == pages && ![page.words containsObject:@"for one"] && !AMCWaitingWords && !AMCFileToCheck);
    }
    page.status = @{@"working": @0};

    // The words of an attempt long ago do not come back in a later chat.
    [app putIntoNewChat:@"old"];
    AMCWaitingSince = [NSDate dateWithTimeIntervalSinceNow:-700];
    [app refreshStatus];
    assert(!AMCWaitingWords && ![page.words containsObject:@"old"]);

    // Refused: nothing, too much, and the demo.
    pages = page.asked.count;
    assert(![app putIntoNewChat:@" \n"] && app.told.count == 1);
    assert(![app putIntoNewChat:[full stringByAppendingString:@"!"]] && [app.told.lastObject isEqual:@"That is more than fits into a quick question. Paste it into the chat."]);
    app.mode = @"demo";
    assert(![app putIntoNewChat:@"hello"] && app.told.count == 3 && page.asked.count == pages);
  }
  puts("The quick question is right");
  return 0;
}

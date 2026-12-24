// What a person chose for this Mac. The preferences of the app keep it, nothing is signed, and no choice changes what an agent may do.
#import <ServiceManagement/ServiceManagement.h>
static NSString * const AMCChoiceMessage = @"amcMac"; // how the settings page asks (preferences/parts/mac.js)

// Each name with its values. The first one counts until a person chooses.
static NSDictionary<NSString *, NSArray<NSString *> *> *AMCChoiceValues(void) {
  return @{@"start.at-login": @[@"off", @"on"], @"start.on-quit": @[@"ask", @"stop", @"keep"], @"computer.keep-awake": @[@"off", @"on"],
    @"window.menu-bar": @[@"on", @"off"], @"window.on-top": @[@"off", @"on"],
    @"window.quick-key": @[@"off", @"option-space", @"control-option-space", @"shift-option-space"],
    @"messages.answer-ready": @[@"never", @"away", @"always"], @"messages.needs-me": @[@"off", @"on"], @"messages.show-names": @[@"off", @"on"]};
}

// What the settings page may read and change. The choices of the notices belong to the account there.
static NSArray<NSString *> *AMCPageChoices(void) {
  return @[@"start.at-login", @"start.on-quit", @"computer.keep-awake", @"window.menu-bar", @"window.on-top"];
}

static NSString * const AMCNoNotices = @"macOS does not let AMC send notices. Allow it in System Settings, Notifications. Then choose it here again.";

@implementation AMCStudioDelegate (Choices)
// Tests have a login item of their own, so they register nothing.
- (SMAppService *)loginItem { return SMAppService.mainAppService; }
- (void)showLoginItems { [SMAppService openSystemSettingsLoginItems]; }
- (BOOL)atHome { return ![NSBundle.mainBundle.bundlePath containsString:@"/AppTranslocation/"]; } // macOS runs a fresh download from a place that is gone later

// Nil when macOS did what the person chose, else why not.
- (NSString *)startWithMac:(BOOL)yes {
  SMAppService *item = self.loginItem;
  if (!yes) return [item unregisterAndReturnError:nil] || item.status == SMAppServiceStatusNotRegistered ? nil :
    @"macOS did not change this. Take AMC out in System Settings, General, Login Items.";
  if (!self.atHome) return @"Move AMC into your Applications folder and open it there. Then choose this again.";
  [item registerAndReturnError:nil];
  if (item.status == SMAppServiceStatusEnabled) return nil;
  if (item.status != SMAppServiceStatusRequiresApproval)
    return @"macOS did not accept this. Move AMC into your Applications folder, open it there and choose this again.";
  [self showLoginItems];
  return @"macOS asks you to allow this in System Settings, General, Login Items.";
}

// Every part of the app asks here for a value.
- (NSString *)chosen:(NSString *)name {
  NSArray<NSString *> *values = AMCChoiceValues()[name];
  NSString *account = AMCAccountChoice(name);
  if ([values containsObject:account]) return account;
  if ([name isEqual:@"start.at-login"]) return self.loginItem.status == SMAppServiceStatusEnabled ? @"on" : @"off";
  if ([name isEqual:@"window.quick-key"]) return AMCHeldKey ?: values[0];
  if ([name isEqual:@"window.on-top"]) return [self.choices boolForKey:AMCKeepOnTopKey] ? @"on" : @"off";
  if ([name isEqual:@"start.on-quit"]) {
    NSInteger kept = [self.choices integerForKey:AMCQuitChoiceKey];
    return kept > 0 && kept < 3 ? values[kept] : values[0];
  }
  NSString *kept = [self.choices stringForKey:name];
  return [values containsObject:kept] ? kept : values.firstObject;
}

// Afterwards `done` gets nil, or a sentence that says why nothing changed.
- (void)choose:(NSString *)value for:(NSString *)name done:(void (^)(NSString *problem))done {
  if (![AMCChoiceValues()[name] containsObject:value]) { done(@"AMC does not know this choice."); return; }
  if ([name isEqual:@"start.at-login"]) { done([self startWithMac:[value isEqual:@"on"]]); return; }
  NSString *taken = [name isEqual:@"window.quick-key"] ? [self holdKey:value] : nil;
  if (taken) { done(taken); return; }
  void (^keep)(void) = ^{
    if ([name isEqual:@"window.on-top"]) [self.choices setBool:[value isEqual:@"on"] forKey:AMCKeepOnTopKey];
    else if ([name isEqual:@"start.on-quit"]) [self.choices setInteger:[AMCChoiceValues()[name] indexOfObject:value] forKey:AMCQuitChoiceKey];
    else [self.choices setObject:value forKey:name];
    [self restoreView];
    if ([name isEqual:@"computer.keep-awake"]) [self refreshStatus];
    done(nil);
  };
  BOOL asks = ([name isEqual:@"messages.answer-ready"] || [name isEqual:@"messages.needs-me"]) && ![value isEqual:AMCChoiceValues()[name][0]];
  if (asks) [self mayNotify:^(BOOL yes) {
    if (yes) keep();
    else done(AMCNoNotices);
  }];
  else keep();
}

// A line with a tick: a switch goes on and off, a choice is one of several.
- (void)pressChoice:(NSMenuItem *)item {
  NSString *name = item.representedObject[0], *value = item.representedObject[1];
  if (AMCAccountChoice(name)) { // the account keeps this one, so the page opens where the person changes it
    [self openAMC:nil];
    [self loadPage:AMCNoticeSettings];
    return;
  }
  if ([value isEqual:@"on"] && [[self chosen:name] isEqual:@"on"]) value = @"off";
  [self choose:value for:name done:^(NSString *problem) { if (problem) [self tell:@"Nothing changed" detail:problem]; }];
}

- (NSMenuItem *)addChoice:(NSString *)title name:(NSString *)name value:(NSString *)value to:(NSMenu *)menu {
  NSMenuItem *item = [self addItem:title action:@selector(pressChoice:) key:@"" to:menu];
  item.representedObject = @[name, value];
  return item;
}

- (void)addChoicesTo:(NSMenu *)appMenu {
  NSMenu *(^add)(NSString *, NSMenu *) = ^NSMenu *(NSString *title, NSMenu *parent) {
    NSMenu *menu = [[NSMenu alloc] initWithTitle:title];
    [parent addItemWithTitle:title action:nil keyEquivalent:@""].submenu = menu;
    return menu;
  };
  NSMenu *mac = add(@"This Mac", appMenu);
  [self addChoice:@"Start AMC with This Mac" name:@"start.at-login" value:@"on" to:mac];
  [self addChoice:@"Keep This Mac Awake While an Agent Works" name:@"computer.keep-awake" value:@"on" to:mac].toolTip = @"A closed lid still sleeps.";
  [self addChoice:@"Show AMC in the Menu Bar" name:@"window.menu-bar" value:@"on" to:mac];
  NSMenu *key = add(@"Quick Question Key", mac);
  [self addChoice:@"No Key" name:@"window.quick-key" value:@"off" to:key];
  [self addChoice:@"Option-Space" name:@"window.quick-key" value:@"option-space" to:key];
  [self addChoice:@"Control-Option-Space" name:@"window.quick-key" value:@"control-option-space" to:key];
  [self addChoice:@"Shift-Option-Space" name:@"window.quick-key" value:@"shift-option-space" to:key];
  [mac addItem:NSMenuItem.separatorItem];
  [mac addItemWithTitle:@"When I quit" action:nil keyEquivalent:@""];
  [self addChoice:@"Ask Me" name:@"start.on-quit" value:@"ask" to:mac];
  [self addChoice:@"Always Stop AMC" name:@"start.on-quit" value:@"stop" to:mac].toolTip = @"AMC still asks before it stops an agent at work.";
  [self addChoice:@"Always Keep AMC Running" name:@"start.on-quit" value:@"keep" to:mac];
  NSMenu *notices = add(@"Notices", appMenu);
  [notices addItemWithTitle:@"When an answer is ready" action:nil keyEquivalent:@""];
  [self addChoice:@"Do Not Tell Me" name:@"messages.answer-ready" value:@"never" to:notices];
  [self addChoice:@"Tell Me While I Am Away" name:@"messages.answer-ready" value:@"away" to:notices];
  [self addChoice:@"Always Tell Me" name:@"messages.answer-ready" value:@"always" to:notices];
  [notices addItem:NSMenuItem.separatorItem];
  [self addChoice:@"Tell Me When an Agent Needs Me" name:@"messages.needs-me" value:@"on" to:notices];
  [notices addItem:NSMenuItem.separatorItem];
  [self addChoice:@"Show the Name of the Chat" name:@"messages.show-names" value:@"on" to:notices].toolTip =
    @"The name that you gave a chat, or the name of an agent that asks. macOS keeps the text of notices.";
}

// The settings page asks with {} or changes one choice with {name, value}, and gets all of them back. Nobody else gets an answer.
- (void)hearChoices:(WKWebViewConfiguration *)configuration {
  [configuration.userContentController addScriptMessageHandlerWithReply:self contentWorld:WKContentWorld.pageWorld name:AMCChoiceMessage];
}

- (void)userContentController:(WKUserContentController *)pages didReceiveScriptMessage:(WKScriptMessage *)message replyHandler:(void (^)(id, NSString *))reply {
  NSString *settings = [[NSURL URLWithString:self.studioURL ?: @""].path stringByAppendingPathComponent:@"settings"];
  NSDictionary *body = message.body;
  if (![message.name isEqual:AMCChoiceMessage] || ![self mayShow:message.frameInfo from:message.webView] || ![self.mode isEqual:@"workspace"] ||
      ![message.webView.URL.path isEqual:settings] || ![body isKindOfClass:NSDictionary.class]) {
    reply(nil, @"AMC cannot change this now. Open the settings of your own workspace in the app.");
    return;
  }
  void (^answer)(NSString * _Nullable) = ^(NSString * _Nullable problem) {
    NSMutableDictionary *now = [NSMutableDictionary dictionary];
    for (NSString *name in AMCPageChoices()) now[name] = [self chosen:name];
    reply(problem ? nil : now, problem);
  };
  if (!body.count) { answer(nil); return; }
  NSString *name = body[@"name"], *value = body[@"value"];
  if (body.count == 2 && [name isEqual:@"messages.allow"]) { // the button Allow (preferences/parts/notices.js)
    [self mayNotify:^(BOOL yes) { answer(yes ? nil : AMCNoNotices); }];
    return;
  }
  if (body.count != 2 || ![AMCPageChoices() containsObject:name] || ![value isKindOfClass:NSString.class]) { answer(@"AMC does not know this choice."); return; }
  [self choose:value for:name done:answer];
}
@end

// What a person chose for this Mac. The preferences of the app keep it, nothing is signed, and no choice changes what an agent may do.

// Each name with its values. The first one counts until a person chooses.
static NSDictionary<NSString *, NSArray<NSString *> *> *AMCChoiceValues(void) {
  return @{@"messages.answer-ready": @[@"never", @"away", @"always"], @"messages.needs-me": @[@"off", @"on"], @"messages.show-names": @[@"off", @"on"]};
}

@implementation AMCStudioDelegate (Choices)
// Every part of the app asks here for a value.
- (NSString *)chosen:(NSString *)name {
  NSArray<NSString *> *values = AMCChoiceValues()[name];
  NSString *kept = [self.choices stringForKey:name];
  return [values containsObject:kept] ? kept : values.firstObject;
}

// Afterwards `done` gets nil, or a sentence that says why nothing changed.
- (void)choose:(NSString *)value for:(NSString *)name done:(void (^)(NSString *problem))done {
  if (![AMCChoiceValues()[name] containsObject:value]) { done(@"AMC does not know this choice."); return; }
  void (^keep)(void) = ^{ [self.choices setObject:value forKey:name]; done(nil); };
  BOOL asks = ([name isEqual:@"messages.answer-ready"] || [name isEqual:@"messages.needs-me"]) && ![value isEqual:AMCChoiceValues()[name][0]];
  if (asks) [self mayNotify:^(BOOL yes) {
    if (yes) keep();
    else done(@"macOS does not let AMC send notices. Allow it in System Settings, Notifications. Then choose it here again.");
  }];
  else keep();
}

// A line with a tick: a switch goes on and off, a choice is one of several.
- (void)pressChoice:(NSMenuItem *)item {
  NSString *name = item.representedObject[0], *value = item.representedObject[1];
  if ([value isEqual:@"on"] && [[self chosen:name] isEqual:@"on"]) value = @"off";
  [self choose:value for:name done:^(NSString *problem) { if (problem) [self tell:@"Nothing changed" detail:problem]; }];
}

- (NSMenuItem *)addChoice:(NSString *)title name:(NSString *)name value:(NSString *)value to:(NSMenu *)menu {
  NSMenuItem *item = [self addItem:title action:@selector(pressChoice:) key:@"" to:menu];
  item.representedObject = @[name, value];
  return item;
}

- (void)addChoicesTo:(NSMenu *)appMenu {
  NSMenu *(^add)(NSString *) = ^NSMenu *(NSString *title) {
    NSMenu *menu = [[NSMenu alloc] initWithTitle:title];
    [appMenu addItemWithTitle:title action:nil keyEquivalent:@""].submenu = menu;
    return menu;
  };
  NSMenu *notices = add(@"Notices");
  [notices addItemWithTitle:@"When an answer is ready" action:nil keyEquivalent:@""];
  [self addChoice:@"Do Not Tell Me" name:@"messages.answer-ready" value:@"never" to:notices];
  [self addChoice:@"Tell Me While I Am Away" name:@"messages.answer-ready" value:@"away" to:notices];
  [self addChoice:@"Always Tell Me" name:@"messages.answer-ready" value:@"always" to:notices];
  [notices addItem:NSMenuItem.separatorItem];
  [self addChoice:@"Tell Me When an Agent Needs Me" name:@"messages.needs-me" value:@"on" to:notices];
  [notices addItem:NSMenuItem.separatorItem];
  [self addChoice:@"Show the Name of the Chat" name:@"messages.show-names" value:@"on" to:notices].toolTip =
    @"A chat without a name of its own shows your first words. macOS keeps the text of notices.";
}
@end

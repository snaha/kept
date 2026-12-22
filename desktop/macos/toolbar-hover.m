#import <WebKit/WebKit.h>

// Track entry and exit without polling, activating the app or intercepting clicks.
@interface KeptToolbarHover : NSView
@property(nonatomic, weak) WKWebView *webView;
@end

@implementation KeptToolbarHover
- (NSView *)hitTest:(NSPoint)point { return nil; }

- (void)mouseEntered:(NSEvent *)event {
    WKWebView *view = self.webView;
    NSPoint point = [view convertPoint:event.locationInWindow fromView:nil];
    CGFloat y = view.isFlipped ? point.y : NSHeight(view.bounds) - point.y;
    y -= view.safeAreaInsets.top;
    NSString *script = [NSString stringWithFormat:
        @"window.dispatchEvent(new CustomEvent('kept-toolbar-hover',{detail:{x:%ld,y:%ld}}))",
        (long)point.x, (long)y];
    [view evaluateJavaScript:script completionHandler:nil];
}

- (void)mouseExited:(NSEvent *)event {
    [self.webView evaluateJavaScript:
        @"window.dispatchEvent(new CustomEvent('kept-toolbar-hover',{detail:false}))"
        completionHandler:nil];
}
@end

void keptTrackToolbar(WKWebView *view) {
    // Include the title bar on systems where WebKit extends beneath it.
    const CGFloat revealHeight = 48;
    KeptToolbarHover *edge = [[KeptToolbarHover alloc] initWithFrame:NSZeroRect];
    edge.webView = view;
    edge.translatesAutoresizingMaskIntoConstraints = NO;
    [edge addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect
        owner:edge userInfo:nil]];
    [view addSubview:edge];
    [NSLayoutConstraint activateConstraints:@[
        [edge.leadingAnchor constraintEqualToAnchor:view.leadingAnchor],
        [edge.trailingAnchor constraintEqualToAnchor:view.trailingAnchor],
        [edge.topAnchor constraintEqualToAnchor:view.topAnchor],
        [edge.bottomAnchor constraintEqualToAnchor:view.safeAreaLayoutGuide.topAnchor constant:revealHeight],
    ]];
}

//! Native AppKit + WebKit application shell for Afterhour.
//!
//! This module only compiles on macOS. It creates an `NSApplication` with a
//! standard native window/titlebar hosting a `WKWebView`, builds the native menu
//! bar, and wires navigation, upload/download and deep-link handling.

use std::cell::{Cell, OnceCell, RefCell};
use std::ptr;

use block2::DynBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{define_class, msg_send, sel, ClassType, DefinedClass, MainThreadOnly};
use objc2_app_kit::{
    NSAlert, NSApplication, NSApplicationActivationPolicy, NSApplicationDelegate,
    NSAutoresizingMaskOptions, NSBackingStoreType, NSEventModifierFlags, NSMenu, NSMenuItem,
    NSModalResponseOK, NSOpenPanel, NSSavePanel, NSWindow, NSWindowDelegate, NSWindowStyleMask,
    NSWorkspace,
};
use objc2_foundation::{
    ns_string, MainThreadMarker, NSArray, NSError, NSNotification, NSObject, NSObjectProtocol,
    NSPoint, NSRect, NSSize, NSString, NSURLRequest, NSURL,
};
use objc2_web_kit::{
    WKAudiovisualMediaTypes, WKDownload, WKDownloadDelegate, WKFrameInfo, WKNavigation,
    WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate, WKNavigationResponse,
    WKNavigationResponsePolicy, WKOpenPanelParameters, WKUIDelegate, WKWebView,
    WKWebViewConfiguration, WKWebsiteDataStore, WKWindowFeatures,
};

use crate::deep_link::{parse_deep_link, HOME_URL};
use crate::policy::{classify_url, loads_new_window_in_app, sign_in_provider, NavigationDecision};
use crate::user_agent::{application_name_for_user_agent, APP_NAME};

const WINDOW_FRAME_AUTOSAVE: &str = "AfterhourMainWindowFrame";
const DEFAULT_WIDTH: f64 = 1280.0;
const DEFAULT_HEIGHT: f64 = 820.0;
const MIN_WIDTH: f64 = 820.0;
const MIN_HEIGHT: f64 = 560.0;

#[derive(Default)]
struct ControllerIvars {
    window: OnceCell<Retained<NSWindow>>,
    web_view: OnceCell<Retained<WKWebView>>,
    pending_url: RefCell<Option<String>>,
    showing_error: Cell<bool>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements and the controller does
    // not implement Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = ControllerIvars]
    struct AppController;

    impl AppController {
        #[unsafe(method_id(init))]
        fn init(this: objc2::rc::Allocated<Self>) -> Retained<Self> {
            let this = this.set_ivars(ControllerIvars::default());
            unsafe { msg_send![super(this), init] }
        }

        #[unsafe(method(reloadPage:))]
        fn reload_page(&self, _sender: Option<&AnyObject>) {
            if let Some(web_view) = self.webview() {
                let _ = unsafe { web_view.reload() };
            }
        }

        #[unsafe(method(forceReloadPage:))]
        fn force_reload_page(&self, _sender: Option<&AnyObject>) {
            if let Some(web_view) = self.webview() {
                let _ = unsafe { web_view.reloadFromOrigin() };
            }
        }

        #[unsafe(method(goBack:))]
        fn go_back(&self, _sender: Option<&AnyObject>) {
            if let Some(web_view) = self.webview() {
                if unsafe { web_view.canGoBack() } {
                    let _ = unsafe { web_view.goBack() };
                }
            }
        }

        #[unsafe(method(goForward:))]
        fn go_forward(&self, _sender: Option<&AnyObject>) {
            if let Some(web_view) = self.webview() {
                if unsafe { web_view.canGoForward() } {
                    let _ = unsafe { web_view.goForward() };
                }
            }
        }

        #[unsafe(method(zoomIn:))]
        fn zoom_in(&self, _sender: Option<&AnyObject>) {
            self.adjust_zoom(0.1);
        }

        #[unsafe(method(zoomOut:))]
        fn zoom_out(&self, _sender: Option<&AnyObject>) {
            self.adjust_zoom(-0.1);
        }

        #[unsafe(method(actualSize:))]
        fn actual_size(&self, _sender: Option<&AnyObject>) {
            if let Some(web_view) = self.webview() {
                unsafe { web_view.setPageZoom(1.0) };
            }
        }

        #[unsafe(method(openInBrowser:))]
        fn open_in_browser(&self, _sender: Option<&AnyObject>) {
            let url = self
                .webview()
                .and_then(|web_view| unsafe { web_view.URL() })
                .unwrap_or_else(|| {
                    NSURL::URLWithString(&NSString::from_str(HOME_URL)).expect("valid home URL")
                });
            let _ = NSWorkspace::sharedWorkspace().openURL(&url);
        }

        #[unsafe(method(openHome:))]
        fn open_home(&self, _sender: Option<&AnyObject>) {
            if let Some(url) = NSURL::URLWithString(&NSString::from_str(HOME_URL)) {
                let _ = NSWorkspace::sharedWorkspace().openURL(&url);
            }
        }

        #[unsafe(method(openStatus:))]
        fn open_status(&self, _sender: Option<&AnyObject>) {
            if let Some(url) =
                NSURL::URLWithString(&NSString::from_str("https://afterhour.party/status"))
            {
                let _ = NSWorkspace::sharedWorkspace().openURL(&url);
            }
        }

        #[unsafe(method(openContact:))]
        fn open_contact(&self, _sender: Option<&AnyObject>) {
            if let Some(url) =
                NSURL::URLWithString(&NSString::from_str("https://afterhour.party/contact"))
            {
                let _ = NSWorkspace::sharedWorkspace().openURL(&url);
            }
        }
    }

    // SAFETY: NSObjectProtocol has no additional requirements.
    unsafe impl NSObjectProtocol for AppController {}

    // SAFETY: Delegate callbacks follow the AppKit signatures.
    unsafe impl NSApplicationDelegate for AppController {
        #[unsafe(method(applicationShouldTerminateAfterLastWindowClosed:))]
        fn should_terminate_after_last_window_closed(&self, _sender: &NSApplication) -> bool {
            true
        }

        #[unsafe(method(application:openURLs:))]
        fn application_open_urls(&self, _application: &NSApplication, urls: &NSArray<NSURL>) {
            for index in 0..urls.count() {
                let url = urls.objectAtIndex(index);
                let Some(absolute) = url.absoluteString() else {
                    continue;
                };
                let raw = absolute.to_string();
                if let Ok(target) = parse_deep_link(&raw) {
                    self.load_url(&target);
                    if let Some(window) = self.ivars().window.get() {
                        window.makeKeyAndOrderFront(None);
                    }
                }
            }
        }
    }

    // SAFETY: Delegate callbacks follow the AppKit signatures.
    unsafe impl NSWindowDelegate for AppController {
        #[unsafe(method(windowWillClose:))]
        fn window_will_close(&self, _notification: &NSNotification) {
            let app = NSApplication::sharedApplication(self.mtm());
            app.terminate(None);
        }
    }

    // SAFETY: Delegate callbacks follow the WebKit signatures.
    unsafe impl WKNavigationDelegate for AppController {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide_navigation_action(
            &self,
            web_view: &WKWebView,
            navigation_action: &WKNavigationAction,
            decision_handler: &DynBlock<dyn Fn(WKNavigationActionPolicy)>,
        ) {
            let request = unsafe { navigation_action.request() };
            let url = request.URL();
            let url_string = url
                .as_ref()
                .and_then(|url| url.absoluteString())
                .map(|value| value.to_string());
            let Some(url_string) = url_string else {
                decision_handler.call((WKNavigationActionPolicy::Cancel,));
                return;
            };

            let decision = classify_url(&url_string);
            if unsafe { navigation_action.shouldPerformDownload() }
                && decision == NavigationDecision::Allow
            {
                decision_handler.call((WKNavigationActionPolicy::Download,));
                return;
            }

            match decision {
                NavigationDecision::Allow => {
                    decision_handler.call((WKNavigationActionPolicy::Allow,));
                }
                NavigationDecision::OpenExternal => {
                    if let Some(provider) = sign_in_provider(&url_string) {
                        decision_handler.call((WKNavigationActionPolicy::Cancel,));
                        self.explain_provider_sign_in(provider);
                        // The sign-in page is still waiting for the provider, so reset it.
                        let _ = unsafe { web_view.reload() };
                        return;
                    }
                    if let Some(url) = url {
                        let _ = NSWorkspace::sharedWorkspace().openURL(&url);
                    }
                    decision_handler.call((WKNavigationActionPolicy::Cancel,));
                }
                NavigationDecision::Block => {
                    decision_handler.call((WKNavigationActionPolicy::Cancel,));
                }
            }
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        fn decide_navigation_response(
            &self,
            _web_view: &WKWebView,
            navigation_response: &WKNavigationResponse,
            decision_handler: &DynBlock<dyn Fn(WKNavigationResponsePolicy)>,
        ) {
            if unsafe { navigation_response.canShowMIMEType() } {
                decision_handler.call((WKNavigationResponsePolicy::Allow,));
            } else {
                decision_handler.call((WKNavigationResponsePolicy::Download,));
            }
        }

        #[unsafe(method(webView:didStartProvisionalNavigation:))]
        fn did_start_provisional_navigation(
            &self,
            _web_view: &WKWebView,
            _navigation: Option<&WKNavigation>,
        ) {
            self.ivars().showing_error.set(false);
        }

        #[unsafe(method(webView:didCommitNavigation:))]
        fn did_commit_navigation(
            &self,
            _web_view: &WKWebView,
            _navigation: Option<&WKNavigation>,
        ) {
            self.update_window_title();
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        fn did_finish_navigation(
            &self,
            _web_view: &WKWebView,
            _navigation: Option<&WKNavigation>,
        ) {
            self.update_window_title();
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn did_fail_provisional_navigation(
            &self,
            web_view: &WKWebView,
            _navigation: Option<&WKNavigation>,
            error: &NSError,
        ) {
            self.handle_load_error(web_view, error);
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn did_fail_navigation(
            &self,
            web_view: &WKWebView,
            _navigation: Option<&WKNavigation>,
            error: &NSError,
        ) {
            self.handle_load_error(web_view, error);
        }

        #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
        fn navigation_action_did_become_download(
            &self,
            _web_view: &WKWebView,
            _navigation_action: &WKNavigationAction,
            download: &WKDownload,
        ) {
            unsafe { download.setDelegate(Some(ProtocolObject::from_ref(self))) };
        }

        #[unsafe(method(webView:navigationResponse:didBecomeDownload:))]
        fn navigation_response_did_become_download(
            &self,
            _web_view: &WKWebView,
            _navigation_response: &WKNavigationResponse,
            download: &WKDownload,
        ) {
            unsafe { download.setDelegate(Some(ProtocolObject::from_ref(self))) };
        }
    }

    // SAFETY: Delegate callbacks follow the WebKit signatures.
    unsafe impl WKUIDelegate for AppController {
        // Called for `target="_blank"` and `window.open`. The app has one window, so Afterhour pages
        // load there. Links to other sites never get here: the navigation policy above has already
        // sent them to the default browser.
        #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn create_web_view(
            &self,
            web_view: &WKWebView,
            _configuration: &WKWebViewConfiguration,
            navigation_action: &WKNavigationAction,
            _window_features: &WKWindowFeatures,
        ) -> Option<Retained<WKWebView>> {
            let request = unsafe { navigation_action.request() };
            let url = request.URL().and_then(|url| url.absoluteString());
            if url.is_some_and(|url| loads_new_window_in_app(&url.to_string())) {
                let _ = unsafe { web_view.loadRequest(&request) };
            }
            None
        }

        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        fn run_open_panel(
            &self,
            _web_view: &WKWebView,
            parameters: &WKOpenPanelParameters,
            _frame: &WKFrameInfo,
            completion_handler: &DynBlock<dyn Fn(*mut NSArray<NSURL>)>,
        ) {
            let mtm = self.mtm();
            let panel = NSOpenPanel::openPanel(mtm);
            panel.setCanChooseFiles(true);
            panel.setCanChooseDirectories(unsafe { parameters.allowsDirectories() });
            panel.setAllowsMultipleSelection(unsafe { parameters.allowsMultipleSelection() });
            if panel.runModal() == NSModalResponseOK {
                let urls = panel.URLs();
                let ptr = &*urls as *const NSArray<NSURL> as *mut NSArray<NSURL>;
                completion_handler.call((ptr,));
            } else {
                completion_handler.call((ptr::null_mut(),));
            }
        }
    }

    // SAFETY: Delegate callbacks follow the WebKit signatures.
    unsafe impl WKDownloadDelegate for AppController {
        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        fn decide_download_destination(
            &self,
            _download: &WKDownload,
            _response: &objc2_foundation::NSURLResponse,
            suggested_filename: &NSString,
            completion_handler: &DynBlock<dyn Fn(*mut NSURL)>,
        ) {
            let mtm = self.mtm();
            let panel = NSSavePanel::savePanel(mtm);
            panel.setTitle(Some(&NSString::from_str("Save Download")));
            panel.setNameFieldStringValue(suggested_filename);
            panel.setCanCreateDirectories(true);
            if panel.runModal() == NSModalResponseOK {
                if let Some(url) = panel.URL() {
                    let ptr = &*url as *const NSURL as *mut NSURL;
                    completion_handler.call((ptr,));
                    return;
                }
            }
            completion_handler.call((ptr::null_mut(),));
        }

        #[unsafe(method(downloadDidFinish:))]
        fn download_did_finish(&self, _download: &WKDownload) {}

        #[unsafe(method(download:didFailWithError:resumeData:))]
        fn download_did_fail(
            &self,
            _download: &WKDownload,
            error: &NSError,
            _resume_data: Option<&objc2_foundation::NSData>,
        ) {
            eprintln!("Download failed: {}", error.localizedDescription());
        }
    }
);

impl AppController {
    fn webview(&self) -> Option<&WKWebView> {
        self.ivars().web_view.get().map(|web_view| &**web_view)
    }

    fn explain_provider_sign_in(&self, provider: &str) {
        let alert = NSAlert::new(self.mtm());
        alert.setMessageText(&NSString::from_str(&format!(
            "{provider} sign-in does not work in the app yet"
        )));
        alert.setInformativeText(&NSString::from_str(&format!(
            "Enter the email address of your {provider} account instead. We will email you a code to sign in."
        )));
        alert.runModal();
    }

    fn adjust_zoom(&self, delta: f64) {
        if let Some(web_view) = self.webview() {
            let current = unsafe { web_view.pageZoom() };
            let next = (current + delta).clamp(0.5, 2.5);
            unsafe { web_view.setPageZoom(next) };
        }
    }

    fn update_window_title(&self) {
        if let (Some(window), Some(web_view)) = (self.ivars().window.get(), self.webview()) {
            if let Some(title) = unsafe { web_view.title() } {
                let title = title.to_string();
                if !title.is_empty() {
                    window.setTitle(&NSString::from_str(&title));
                }
            }
        }
    }

    fn load_url(&self, url: &str) {
        if let Some(web_view) = self.webview() {
            if let Some(ns_url) = NSURL::URLWithString(&NSString::from_str(url)) {
                let request = NSURLRequest::requestWithURL(&ns_url);
                unsafe {
                    let _ = web_view.loadRequest(&request);
                }
            }
        } else {
            *self.ivars().pending_url.borrow_mut() = Some(url.to_string());
        }
    }

    fn handle_load_error(&self, web_view: &WKWebView, error: &NSError) {
        // NSURLErrorCancelled (-999) and WebKit frame-load-interrupted (102) are
        // expected when a navigation turns into a download or is replaced.
        let code = error.code();
        if code == -999 || code == 102 || self.ivars().showing_error.get() {
            return;
        }
        let detail = error.localizedDescription().to_string();
        self.ivars().showing_error.set(true);
        let html = offline_error_html(&detail);
        let base_url = NSURL::URLWithString(&NSString::from_str(HOME_URL));
        unsafe {
            web_view.loadHTMLString_baseURL(&NSString::from_str(&html), base_url.as_deref());
        }
    }

    fn setup(&self, app: &NSApplication) {
        let mtm = self.mtm();
        app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
        self.build_menu(app, mtm);

        let frame = NSRect::new(
            NSPoint::new(0.0, 0.0),
            NSSize::new(DEFAULT_WIDTH, DEFAULT_HEIGHT),
        );
        let window = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                frame,
                NSWindowStyleMask::Titled
                    | NSWindowStyleMask::Closable
                    | NSWindowStyleMask::Miniaturizable
                    | NSWindowStyleMask::Resizable,
                NSBackingStoreType::Buffered,
                false,
            )
        };
        unsafe { window.setReleasedWhenClosed(false) };
        window.setTitle(&NSString::from_str(APP_NAME));
        window.setContentMinSize(NSSize::new(MIN_WIDTH, MIN_HEIGHT));
        window.setMinSize(NSSize::new(MIN_WIDTH, MIN_HEIGHT));
        window.setDelegate(Some(ProtocolObject::from_ref(self)));

        let configuration = unsafe { WKWebViewConfiguration::new(mtm) };
        let data_store = unsafe { WKWebsiteDataStore::defaultDataStore(mtm) };
        unsafe {
            configuration.setWebsiteDataStore(&data_store);
            configuration.setApplicationNameForUserAgent(Some(&NSString::from_str(
                &application_name_for_user_agent(),
            )));
            configuration
                .setMediaTypesRequiringUserActionForPlayback(WKAudiovisualMediaTypes::None);
            configuration.setAllowsAirPlayForMediaPlayback(true);
            let preferences = configuration.preferences();
            preferences.setElementFullscreenEnabled(true);
        }

        let web_view = unsafe {
            WKWebView::initWithFrame_configuration(WKWebView::alloc(mtm), frame, &configuration)
        };
        web_view.setAutoresizingMask(
            NSAutoresizingMaskOptions::ViewWidthSizable
                | NSAutoresizingMaskOptions::ViewHeightSizable,
        );
        unsafe {
            web_view.setNavigationDelegate(Some(ProtocolObject::from_ref(self)));
            web_view.setUIDelegate(Some(ProtocolObject::from_ref(self)));
            web_view.setAllowsBackForwardNavigationGestures(true);
            web_view.setAllowsMagnification(true);
        }
        window.setContentView(Some(&web_view));

        let autosave = NSString::from_str(WINDOW_FRAME_AUTOSAVE);
        window.setFrameAutosaveName(&autosave);
        if !window.setFrameUsingName(&autosave) {
            window.center();
        }
        window.makeKeyAndOrderFront(None);

        let _ = self.ivars().web_view.set(web_view);
        let _ = self.ivars().window.set(window);

        let initial = self
            .ivars()
            .pending_url
            .borrow_mut()
            .take()
            .unwrap_or_else(|| HOME_URL.to_string());
        self.load_url(&initial);

        #[allow(deprecated)]
        app.activateIgnoringOtherApps(true);
    }

    fn build_menu(&self, app: &NSApplication, mtm: MainThreadMarker) {
        let main_menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(""));
        let target: &AnyObject = ProtocolObject::<dyn NSObjectProtocol>::from_ref(self).as_ref();

        // Application menu.
        let app_item = unsafe {
            NSMenuItem::initWithTitle_action_keyEquivalent(
                NSMenuItem::alloc(mtm),
                &NSString::from_str(APP_NAME),
                None,
                &NSString::from_str(""),
            )
        };
        let app_menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(APP_NAME));
        add_item(
            &app_menu,
            mtm,
            &format!("About {APP_NAME}"),
            Some(sel!(orderFrontStandardAboutPanel:)),
            "",
            NSEventModifierFlags::empty(),
            None,
        );
        app_menu.addItem(&NSMenuItem::separatorItem(mtm));
        let services_item = unsafe {
            app_menu.addItemWithTitle_action_keyEquivalent(
                ns_string!("Services"),
                None,
                ns_string!(""),
            )
        };
        let services_menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(""));
        app.setServicesMenu(Some(&services_menu));
        services_item.setSubmenu(Some(&services_menu));
        app_menu.addItem(&NSMenuItem::separatorItem(mtm));
        add_item(
            &app_menu,
            mtm,
            &format!("Hide {APP_NAME}"),
            Some(sel!(hide:)),
            "h",
            NSEventModifierFlags::Command,
            None,
        );
        add_item(
            &app_menu,
            mtm,
            "Hide Others",
            Some(sel!(hideOtherApplications:)),
            "h",
            NSEventModifierFlags::Command | NSEventModifierFlags::Option,
            None,
        );
        add_item(
            &app_menu,
            mtm,
            "Show All",
            Some(sel!(unhideAllApplications:)),
            "",
            NSEventModifierFlags::empty(),
            None,
        );
        app_menu.addItem(&NSMenuItem::separatorItem(mtm));
        add_item(
            &app_menu,
            mtm,
            &format!("Quit {APP_NAME}"),
            Some(sel!(terminate:)),
            "q",
            NSEventModifierFlags::Command,
            None,
        );
        app_item.setSubmenu(Some(&app_menu));
        main_menu.addItem(&app_item);

        // Edit menu.
        let edit_item = top_level_item(mtm, "Edit");
        let edit_menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str("Edit"));
        add_item(
            &edit_menu,
            mtm,
            "Undo",
            Some(sel!(undo:)),
            "z",
            NSEventModifierFlags::Command,
            None,
        );
        add_item(
            &edit_menu,
            mtm,
            "Redo",
            Some(sel!(redo:)),
            "z",
            NSEventModifierFlags::Command | NSEventModifierFlags::Shift,
            None,
        );
        edit_menu.addItem(&NSMenuItem::separatorItem(mtm));
        add_item(
            &edit_menu,
            mtm,
            "Cut",
            Some(sel!(cut:)),
            "x",
            NSEventModifierFlags::Command,
            None,
        );
        add_item(
            &edit_menu,
            mtm,
            "Copy",
            Some(sel!(copy:)),
            "c",
            NSEventModifierFlags::Command,
            None,
        );
        add_item(
            &edit_menu,
            mtm,
            "Paste",
            Some(sel!(paste:)),
            "v",
            NSEventModifierFlags::Command,
            None,
        );
        add_item(
            &edit_menu,
            mtm,
            "Select All",
            Some(sel!(selectAll:)),
            "a",
            NSEventModifierFlags::Command,
            None,
        );
        edit_item.setSubmenu(Some(&edit_menu));
        main_menu.addItem(&edit_item);

        // View menu.
        let view_item = top_level_item(mtm, "View");
        let view_menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str("View"));
        add_item(
            &view_menu,
            mtm,
            "Reload",
            Some(sel!(reloadPage:)),
            "r",
            NSEventModifierFlags::Command,
            Some(target),
        );
        add_item(
            &view_menu,
            mtm,
            "Reload From Origin",
            Some(sel!(forceReloadPage:)),
            "r",
            NSEventModifierFlags::Command | NSEventModifierFlags::Shift,
            Some(target),
        );
        view_menu.addItem(&NSMenuItem::separatorItem(mtm));
        add_item(
            &view_menu,
            mtm,
            "Back",
            Some(sel!(goBack:)),
            "[",
            NSEventModifierFlags::Command,
            Some(target),
        );
        add_item(
            &view_menu,
            mtm,
            "Forward",
            Some(sel!(goForward:)),
            "]",
            NSEventModifierFlags::Command,
            Some(target),
        );
        view_menu.addItem(&NSMenuItem::separatorItem(mtm));
        add_item(
            &view_menu,
            mtm,
            "Zoom In",
            Some(sel!(zoomIn:)),
            "+",
            NSEventModifierFlags::Command,
            Some(target),
        );
        add_item(
            &view_menu,
            mtm,
            "Zoom Out",
            Some(sel!(zoomOut:)),
            "-",
            NSEventModifierFlags::Command,
            Some(target),
        );
        add_item(
            &view_menu,
            mtm,
            "Actual Size",
            Some(sel!(actualSize:)),
            "0",
            NSEventModifierFlags::Command,
            Some(target),
        );
        view_menu.addItem(&NSMenuItem::separatorItem(mtm));
        add_item(
            &view_menu,
            mtm,
            "Open in Browser",
            Some(sel!(openInBrowser:)),
            "o",
            NSEventModifierFlags::Command | NSEventModifierFlags::Shift,
            Some(target),
        );
        add_item(
            &view_menu,
            mtm,
            "Toggle Full Screen",
            Some(sel!(toggleFullScreen:)),
            "f",
            NSEventModifierFlags::Command | NSEventModifierFlags::Control,
            None,
        );
        view_item.setSubmenu(Some(&view_menu));
        main_menu.addItem(&view_item);

        // Window menu.
        let window_item = top_level_item(mtm, "Window");
        let window_menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str("Window"));
        add_item(
            &window_menu,
            mtm,
            "Minimize",
            Some(sel!(performMiniaturize:)),
            "m",
            NSEventModifierFlags::Command,
            None,
        );
        add_item(
            &window_menu,
            mtm,
            "Zoom",
            Some(sel!(performZoom:)),
            "",
            NSEventModifierFlags::empty(),
            None,
        );
        window_menu.addItem(&NSMenuItem::separatorItem(mtm));
        add_item(
            &window_menu,
            mtm,
            "Bring All to Front",
            Some(sel!(arrangeInFront:)),
            "",
            NSEventModifierFlags::empty(),
            None,
        );
        window_item.setSubmenu(Some(&window_menu));
        app.setWindowsMenu(Some(&window_menu));
        main_menu.addItem(&window_item);

        // Help menu.
        let help_item = top_level_item(mtm, "Help");
        let help_menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str("Help"));
        add_item(
            &help_menu,
            mtm,
            "Afterhour Website",
            Some(sel!(openHome:)),
            "",
            NSEventModifierFlags::empty(),
            Some(target),
        );
        add_item(
            &help_menu,
            mtm,
            "Service Status",
            Some(sel!(openStatus:)),
            "",
            NSEventModifierFlags::empty(),
            Some(target),
        );
        add_item(
            &help_menu,
            mtm,
            "Contact Support",
            Some(sel!(openContact:)),
            "",
            NSEventModifierFlags::empty(),
            Some(target),
        );
        help_item.setSubmenu(Some(&help_menu));
        app.setHelpMenu(Some(&help_menu));
        main_menu.addItem(&help_item);

        app.setMainMenu(Some(&main_menu));
    }
}

fn top_level_item(mtm: MainThreadMarker, title: &str) -> Retained<NSMenuItem> {
    unsafe {
        NSMenuItem::initWithTitle_action_keyEquivalent(
            NSMenuItem::alloc(mtm),
            &NSString::from_str(title),
            None,
            &NSString::from_str(""),
        )
    }
}

#[allow(clippy::too_many_arguments)]
fn add_item(
    menu: &NSMenu,
    mtm: MainThreadMarker,
    title: &str,
    selector: Option<objc2::runtime::Sel>,
    key: &str,
    modifiers: NSEventModifierFlags,
    target: Option<&AnyObject>,
) {
    let item = unsafe {
        NSMenuItem::initWithTitle_action_keyEquivalent(
            NSMenuItem::alloc(mtm),
            &NSString::from_str(title),
            selector,
            &NSString::from_str(key),
        )
    };
    item.setKeyEquivalentModifierMask(modifiers);
    unsafe { item.setTarget(target) };
    menu.addItem(&item);
}

fn escape_html(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn offline_error_html(detail: &str) -> String {
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Afterhour — Offline</title>
<style>
  :root {{ color-scheme: dark; }}
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: #101010; color: #f5f1ea;
    font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif; }}
  main {{ max-width: 460px; padding: 40px 28px; text-align: center; }}
  .mark {{ width: 64px; height: 64px; margin: 0 auto 22px; border-radius: 14px;
    background: #ff693c; color: #101010; display: grid; place-items: center;
    font-weight: 800; font-size: 34px; letter-spacing: -0.06em; }}
  h1 {{ margin: 0 0 10px; font-size: 26px; letter-spacing: -0.02em; }}
  p {{ margin: 0 0 22px; color: #b9b2a8; font-size: 14px; line-height: 1.55; }}
  .actions {{ display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }}
  a, button {{ appearance: none; border: 1px solid #35312c; border-radius: 999px;
    padding: 10px 20px; font: inherit; font-weight: 600; font-size: 14px;
    text-decoration: none; cursor: pointer; }}
  .primary {{ background: #ff693c; border-color: #ff693c; color: #101010; }}
  .secondary {{ background: transparent; color: #f5f1ea; }}
  code {{ display: block; margin-top: 22px; color: #7e776e; font-size: 11px;
    word-break: break-word; }}
</style>
</head>
<body>
<main>
  <div class="mark">A</div>
  <h1>You’re offline</h1>
  <p>Afterhour couldn’t reach the network. Check your connection, then try again.</p>
  <div class="actions">
    <a class="primary" href="https://afterhour.party/">Try again</a>
    <a class="secondary" href="https://afterhour.party/status">Service status</a>
  </div>
  <code>{}</code>
</main>
</body>
</html>"#,
        escape_html(detail)
    )
}

/// Entry point called by `main` on macOS.
pub fn run() {
    let Some(mtm) = MainThreadMarker::new() else {
        eprintln!("Afterhour must run on the main thread");
        std::process::exit(1);
    };
    let app = NSApplication::sharedApplication(mtm);
    let controller: Retained<AppController> = unsafe { msg_send![AppController::class(), new] };
    app.setDelegate(Some(ProtocolObject::from_ref(&*controller)));
    controller.setup(&app);
    app.run();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_page_escapes_error_detail() {
        let html = offline_error_html("<script>alert(1)</script>");
        assert!(html.contains("You’re offline"));
        assert!(html.contains("https://afterhour.party/"));
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;"));
    }
}

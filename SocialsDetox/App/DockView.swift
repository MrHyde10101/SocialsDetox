import SwiftUI

/// Items in the edge-swipe dock.
enum DockItem: Hashable {
    case site(Site)
    case settings

    static var all: [DockItem] { Site.allCases.map { DockItem.site($0) } + [.settings] }

    var symbol: String {
        switch self {
        case .site(let site): return site.symbol
        case .settings: return "gearshape"
        }
    }

    var title: String {
        switch self {
        case .site(let site): return site.title
        case .settings: return "Settings"
        }
    }
}

/// Shared geometry, so the gesture (in the store) and the drawing agree on where each item is.
enum DockLayout {
    static let itemSize: CGFloat = 54
    static let spacing: CGFloat = 12
    static let padding: CGFloat = 10
    static let edgeGap: CGFloat = 10
    static let revealDistance: CGFloat = 90
    static var width: CGFloat { itemSize + padding * 2 }
    static var height: CGFloat {
        let n = CGFloat(DockItem.all.count)
        return n * itemSize + (n - 1) * spacing + padding * 2
    }

    static func itemCenterY(_ index: Int, dockCenterY: CGFloat) -> CGFloat {
        dockCenterY - height / 2 + padding + itemSize / 2 + CGFloat(index) * (itemSize + spacing)
    }

    static func item(atY y: CGFloat, dockCenterY: CGFloat) -> DockItem? {
        for (index, item) in DockItem.all.enumerated()
        where abs(y - itemCenterY(index, dockCenterY: dockCenterY)) <= (itemSize + spacing) / 2 {
            return item
        }
        return nil
    }
}

struct DockState: Equatable {
    /// 0 = hidden, 1 = fully out.
    var progress: CGFloat = 0
    /// Vertical centre in window coordinates (follows your thumb).
    var centerY: CGFloat = 0
    var hovered: DockItem?
    /// Stays open for tapping after a swipe that didn't land on an item.
    var pinned = false
}

/// Full-screen overlay drawing the dock. Coordinates are window coordinates.
struct DockOverlay: View {
    @EnvironmentObject private var store: WebViewStore
    let current: Site?

    var body: some View {
        let dock = store.dock
        GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                Color.black.opacity(0.18 * dock.progress)
                    .contentShape(Rectangle())
                    .onTapGesture { store.closeDock() }

                VStack(spacing: DockLayout.spacing) {
                    ForEach(DockItem.all, id: \.self) { item in
                        DockButton(item: item,
                                   isCurrent: current.map { DockItem.site($0) } == item,
                                   isHovered: dock.hovered == item) {
                            store.pick(item)
                        }
                    }
                }
                .padding(DockLayout.padding)
                .background(.regularMaterial, in: Capsule())
                .overlay(Capsule().strokeBorder(Color.white.opacity(0.2), lineWidth: 0.5))
                .shadow(color: .black.opacity(0.22), radius: 14, y: 4)
                .position(x: geo.size.width - DockLayout.edgeGap - DockLayout.width / 2
                             + (1 - dock.progress) * (DockLayout.width + DockLayout.edgeGap + 12),
                          y: dock.centerY)
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(dock.pinned)
    }
}

private struct DockButton: View {
    let item: DockItem
    let isCurrent: Bool
    let isHovered: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: item.symbol)
                .font(.system(size: 21, weight: .semibold))
                .foregroundStyle(.primary)
                .frame(width: DockLayout.itemSize, height: DockLayout.itemSize)
                .background(Circle().fill(isCurrent ? Color.accentColor.opacity(0.28) : Color.primary.opacity(0.07)))
                .scaleEffect(isHovered ? 1.16 : 1)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(item.title)
        .overlay(alignment: .trailing) {
            if isHovered {
                Text(item.title)
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(.regularMaterial, in: Capsule())
                    .fixedSize()
                    .offset(x: -(DockLayout.itemSize + 18))
                    .transition(.opacity)
            }
        }
        .animation(.spring(response: 0.22, dampingFraction: 0.75), value: isHovered)
    }
}

import SwiftUI

struct ContentView: View {
    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: "circle.circle")
                .imageScale(.large)
                .foregroundStyle(.tint)
            Text("__DISPLAY_SWIFT__")
                .font(.title)
        }
        .padding()
    }
}

#Preview {
    ContentView()
}

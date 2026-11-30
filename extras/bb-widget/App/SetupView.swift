import SwiftUI

/// The app's only screen: where the widget reads from, the token, Save, Check now, and how to add the widget.
struct SetupView: View {
  @State private var model = SetupModel()
  @FocusState private var focused: Field?

  private enum Field { case address, token }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          TextField("Address", text: $model.address, prompt: Text(FeedAddress.placeholder))
            .keyboardType(.URL)
            .textContentType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .focused($focused, equals: .address)
            .submitLabel(.next)
            .onSubmit { focused = .token }
        } header: {
          Text("Address")
        } footer: {
          Text("The widget feed address from bb on your Mac. It must start with https://")
        }

        Section {
          HStack {
            SecureField("Token", text: $model.tokenField,
                        prompt: Text(model.hasToken ? "Saved. Paste a new one to replace it" : "Paste the token from your Mac"))
              .textContentType(.password)
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled()
              .focused($focused, equals: .token)
              .submitLabel(.done)
            PasteButton(payloadType: String.self) { strings in
              let pasted = strings.first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
              Task { @MainActor in model.tokenField = pasted }
            }
            .labelStyle(.iconOnly)
            .buttonBorderShape(.capsule)
          }
        } header: {
          Text("Token")
        } footer: {
          Text("Kept in this phone's Keychain, where only this app and its widget can read it.")
        }

        Section {
          Button("Save") {
            focused = nil
            model.save()
          }
          .disabled(model.isChecking)
          Button {
            focused = nil
            Task { await model.check() }
          } label: {
            HStack {
              Text("Check now")
              if model.isChecking {
                Spacer()
                ProgressView()
              }
            }
          }
          .disabled(model.isChecking)
        } footer: {
          Text(model.resultLine)
            .font(.callout)
            .foregroundStyle(color(model.tone))
            .accessibilityIdentifier("result")
        }

        Section("How to add the widget") {
          VStack(alignment: .leading, spacing: 6) {
            Text("1. Hold an empty spot on your home screen until the apps jiggle.")
            Text("2. Tap Edit, then Add Widget.")
            Text("3. Search for \u{201C}bb Widget\u{201D}, pick a size and tap Add Widget.")
          }
          .font(.subheadline)
          Text("The widget asks bb about every 15 minutes. A tap on a chat opens it in bb, if your bb has a public address.")
            .font(.footnote)
            .foregroundStyle(.secondary)
        }

        Section {
          Text("This app talks only to the address you enter. The address and token stay on this phone.")
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
      }
      .navigationTitle("bb Widget")
    }
  }

  private func color(_ tone: SetupModel.Tone) -> Color {
    switch tone {
    case .neutral: .secondary
    case .good: .green
    case .bad: .red
    }
  }
}

#Preview {
  SetupView()
}

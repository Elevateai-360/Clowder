/// Maps an Accessibility role to the control type names the Windows helper uses.
/// Returns nil for roles that are not kept in the control list.
public func controlType(role: String, parentRole: String?) -> String? {
    switch role {
    case "AXButton": return "Button"
    case "AXTextField", "AXTextArea": return "Edit"
    case "AXCheckBox": return "CheckBox"
    case "AXRadioButton": return parentRole == "AXTabGroup" ? "TabItem" : "RadioButton"
    case "AXPopUpButton", "AXComboBox": return "ComboBox"
    case "AXMenuItem": return "MenuItem"
    case "AXLink": return "Hyperlink"
    case "AXRow": return "ListItem"
    case "AXCell": return "DataItem"
    case "AXStaticText": return "Text"
    case "AXWebArea": return "Document"
    case "AXSlider": return "Slider"
    case "AXMenuButton": return "SplitButton"
    default: return nil
    }
}
